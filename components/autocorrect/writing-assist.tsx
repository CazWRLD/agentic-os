"use client";

/**
 * The Chat composer's writing check, Grammarly-style but local:
 *   - spelling (red), grammar (blue) and clarity (violet) underlines, from the
 *     word list and rules in lib/autocorrect/checker.ts (no network);
 *   - hover or click an underline for a card: the fix, a one-line reason,
 *     Tab or click to accept, Esc to close, Ignore / Add to dictionary /
 *     turn the check off (kept in localStorage);
 *   - "Apply all", and an Undo chip after any change it makes (Ctrl+Z works too);
 *   - after dictation, a cleanup pass by the assistant that fixes misheard
 *     words using the conversation, shown as a diff you can revert word by
 *     word (or all at once) before sending;
 *   - "Fix with <agent>": an optional rewrite, shown the same way.
 *
 * Live autocorrect while typing (fixing "teh" on space) stays in
 * components/autocorrect/autocorrect.tsx, which covers every text box.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check, Loader2, Mic, Sparkles, Undo2, X } from "lucide-react";
import type { Dict } from "@/lib/autocorrect/engine";
import { loadDict } from "@/lib/autocorrect/load-dict";
import { applyFixes, findIssues, issueKey, RULE_LABEL, type Issue, type IssueKind } from "@/lib/autocorrect/checker";
import { changedShare, diffWords, joinDiff, type DiffChunk } from "@/lib/autocorrect/diff";
import {
  AUTOCORRECT_PREFS_EVENT, DEFAULT_AUTOCORRECT_PREFS, ignoreIssue, learnWord, loadAutocorrectPrefs, setRuleOff, type AutocorrectPrefs,
} from "@/lib/autocorrect/prefs";
import { replaceRange } from "./autocorrect";

export type WritingAssistHandle = {
  /** Dictation just ended: `before` is what the box held before the mic started; the rest is what was heard. */
  reviewDictation: (before: string) => void;
};

export const ISSUE_COLOR: Record<IssueKind, string> = {
  spelling: "rgb(248 113 113)",
  grammar: "rgb(96 165 250)",
  clarity: "rgb(192 132 252)",
};
const KIND_LABEL: Record<IssueKind, string> = { spelling: "Spelling", grammar: "Grammar", clarity: "Clarity" };

/** Fixes the offline fallback may apply to a transcript: none of them can change meaning. */
const SAFE_LOCAL = new Set(["cap-i", "apostrophe", "capital", "repeat", "filler", "space-before", "double-space"]);
/** A voice cleanup that touches more than this share of the words is refused as a rewrite. */
const MAX_VOICE_CHANGE = 0.5;

type Review = {
  source: "voice" | "rewrite";
  status: "working" | "ready" | "same" | "kept" | "failed";
  /** Box text before the reviewed part (dictation appends after it). */
  base: string;
  /** What was heard (voice) or typed (rewrite). */
  original: string;
  chunks: DiffChunk[];
  reverted: number[];
  /** Why each change was made, by chunk index. */
  why: Record<number, string>;
  /** The reviewed part as it sits in the box right now. */
  applied: string;
  note?: string;
};

type Props = {
  box: RefObject<HTMLTextAreaElement | null>;
  /** The box's text (the composer is a controlled textarea). */
  value: string;
  agent: string;
  auth: Record<string, string>;
  /** The last few lines of the conversation, for the cleanup's context. */
  context: () => string[];
};

export const WritingAssist = forwardRef<WritingAssistHandle, Props>(function WritingAssist({ box, value, agent, auth, context }, ref) {
  const [dict, setDict] = useState<Dict | null>(null);
  const [prefs, setPrefs] = useState<AutocorrectPrefs>(DEFAULT_AUTOCORRECT_PREFS);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [recheck, setRecheck] = useState(0);
  /** Closed with Esc: hidden until the page reloads (Ignore remembers it). Keyed by issueKey. */
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<{ id: string; pinned: boolean } | null>(null);
  const [undo, setUndo] = useState<{ before: string; after: string; label: string } | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const reviewCtl = useRef<AbortController | null>(null);
  const [el, setEl] = useState<HTMLTextAreaElement | null>(null);

  useEffect(() => { setEl(box.current); });
  useEffect(() => {
    const load = () => setPrefs(loadAutocorrectPrefs());
    load();
    window.addEventListener(AUTOCORRECT_PREFS_EVENT, load);
    window.addEventListener("storage", load);
    loadDict().then(setDict).catch(() => { /* no underlines without the word list */ });
    return () => { window.removeEventListener(AUTOCORRECT_PREFS_EVENT, load); window.removeEventListener("storage", load); };
  }, []);

  const on = prefs.mode !== "off";

  // Check the text a moment after typing stops. The word under the caret waits until it's finished.
  useEffect(() => {
    if (!dict || !on) { setIssues([]); return; }
    const h = setTimeout(() => {
      const b = box.current;
      const caret = b && document.activeElement === b && b.selectionStart === b.selectionEnd ? b.selectionEnd ?? undefined : undefined;
      setIssues(findIssues(value, dict, {
        learned: new Set(prefs.learned), ignored: new Set(prefs.ignored ?? []), offRules: new Set(prefs.offRules ?? []), agentName: agent, caret,
      }));
    }, 220);
    return () => clearTimeout(h);
  }, [value, dict, prefs, agent, on, recheck, box]);

  // Leaving the box finishes the word under the caret.
  useEffect(() => {
    if (!el) return;
    const blur = () => setRecheck((n) => n + 1);
    el.addEventListener("blur", blur);
    return () => el.removeEventListener("blur", blur);
  }, [el]);

  /** Issues that still match the text on screen (offsets go stale while typing, for a moment). */
  const live = useMemo(
    () => issues.filter((i) => value.slice(i.start, i.end) === i.text && !dismissed.has(issueKey(i))),
    [issues, value, dismissed],
  );
  const fixable = live.filter((i) => i.fixes.length);
  const openIssue = open ? live.find((i) => i.id === open.id) ?? null : null;
  useEffect(() => { if (open && !openIssue) setOpen(null); }, [open, openIssue]);

  // The Undo chip lasts until the text changes again (or 10 seconds).
  useEffect(() => {
    if (!undo) return;
    if (value !== undo.after) { setUndo(null); return; }
    const h = setTimeout(() => setUndo(null), 10_000);
    return () => clearTimeout(h);
  }, [undo, value]);

  // Sending the message (the box empties) ends any review.
  useEffect(() => {
    if (review && !value.trim()) { reviewCtl.current?.abort(); setReview(null); }
  }, [value, review]);

  // ---- changing the text ---------------------------------------------------

  const accept = useCallback((i: Issue, fix: string) => {
    const b = box.current;
    if (!b || b.value.slice(i.start, i.end) !== i.text) return;
    const before = b.value;
    const caret = b.selectionEnd ?? i.end;
    const shift = fix.length - (i.end - i.start);
    replaceRange(b, i.start, i.end, fix, caret >= i.end ? caret + shift : i.start + fix.length);
    setUndo({ before, after: b.value, label: fix ? `“${i.text.trim() || "space"}” → “${fix.trim() || " "}”` : `removed “${i.text.trim()}”` });
    setOpen(null);
  }, [box]);

  const applyAll = useCallback(() => {
    const b = box.current;
    if (!b || !fixable.length) return;
    const before = b.value;
    const after = applyFixes(before, fixable);
    if (after === before) return;
    replaceRange(b, 0, before.length, after, after.length);
    setUndo({ before, after: b.value, label: `${fixable.length} fix${fixable.length === 1 ? "" : "es"}` });
    setOpen(null);
  }, [box, fixable]);

  const undoLast = () => {
    const b = box.current;
    if (!b || !undo || b.value !== undo.after) { setUndo(null); return; }
    replaceRange(b, 0, b.value.length, undo.before, undo.before.length);
    setUndo(null);
  };

  const dismiss = (i: Issue) => { setDismissed((d) => new Set(d).add(issueKey(i))); setOpen(null); box.current?.focus(); };

  // ---- hover, click and keys on the box ------------------------------------

  const spans = useRef(new Map<string, HTMLSpanElement>());
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const liveRef = useRef(live);
  liveRef.current = live;
  const openRef = useRef(open);
  openRef.current = open;
  const openIssueRef = useRef(openIssue);
  openIssueRef.current = openIssue;
  const acceptRef = useRef(accept);
  acceptRef.current = accept;

  useEffect(() => {
    if (!el) return;
    const hit = (x: number, y: number) => {
      for (const i of liveRef.current) {
        const s = spans.current.get(i.id);
        if (!s) continue;
        for (const r of s.getClientRects()) if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 2 && y <= r.bottom + 4) return i;
      }
      return null;
    };
    const onMove = (e: MouseEvent) => {
      const i = hit(e.clientX, e.clientY);
      clearTimeout(hoverTimer.current);
      if (i) {
        clearTimeout(hideTimer.current);
        if (openRef.current?.id !== i.id) hoverTimer.current = setTimeout(() => setOpen({ id: i.id, pinned: false }), 300);
      } else if (openRef.current && !openRef.current.pinned) {
        hideTimer.current = setTimeout(() => setOpen((o) => (o && !o.pinned ? null : o)), 350);
      }
    };
    const onLeave = () => {
      clearTimeout(hoverTimer.current);
      if (openRef.current && !openRef.current.pinned) hideTimer.current = setTimeout(() => setOpen((o) => (o && !o.pinned ? null : o)), 350);
    };
    const onClick = () => {
      const c = el.selectionStart ?? -1;
      if (c !== el.selectionEnd) return;
      const i = liveRef.current.find((x) => c >= x.start && c <= x.end);
      if (i) setOpen({ id: i.id, pinned: true });
      else setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const cur = openIssueRef.current;
      if (e.key === "Escape" && cur) {
        e.preventDefault();
        e.stopPropagation();
        setDismissed((d) => new Set(d).add(issueKey(cur)));
        setOpen(null);
        return;
      }
      if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      // Tab takes the fix for the open card, or for the underline the caret is touching.
      const c = el.selectionStart ?? -1;
      const target = cur ?? (c === el.selectionEnd ? liveRef.current.find((x) => x.fixes.length && c >= x.start && c <= x.end) : undefined);
      if (!target?.fixes.length) return;
      e.preventDefault();
      e.stopPropagation();
      acceptRef.current(target, target.fixes[0]);
    };
    el.addEventListener("mousemove", onMove);
    el.addEventListener("mouseleave", onLeave);
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", onLeave);
      el.removeEventListener("click", onClick);
      el.removeEventListener("keydown", onKey);
      clearTimeout(hoverTimer.current);
      clearTimeout(hideTimer.current);
    };
  }, [el]);

  // ---- the cleanup pass (dictation) and "Fix with <agent>" ------------------

  /** Put a reviewed part into the box, if the box still holds what we last put there. */
  const place = useCallback((r: Review, next: string): boolean => {
    const b = box.current;
    if (!b || b.value !== r.base + r.applied) return false;
    replaceRange(b, r.base.length, b.value.length, next, r.base.length + next.length);
    return true;
  }, [box]);

  const runCleanup = useCallback(async (source: "voice" | "rewrite", base: string, original: string) => {
    reviewCtl.current?.abort();
    const ctl = new AbortController();
    reviewCtl.current = ctl;
    const start: Review = { source, status: "working", base, original, chunks: [], reverted: [], why: {}, applied: original };
    setReview(start);
    let text: string | null = null;
    let changes: { from: string; to: string; why: string }[] = [];
    let note: string | undefined;
    try {
      const r = await fetch("/api/autocorrect", {
        method: "POST", headers: { ...auth, "content-type": "application/json" }, signal: ctl.signal,
        body: JSON.stringify({ mode: source, text: original, context: context() }),
      });
      const d = (await r.json().catch(() => ({}))) as { text?: string; changes?: typeof changes; error?: string; offline?: boolean };
      if (r.ok && d.text) { text = d.text; changes = d.changes ?? []; }
      else note = d.offline ? `${agent} is offline` : d.error ?? `cleanup ${r.status}`;
    } catch (e) {
      if (ctl.signal.aborted) return;
      note = (e as Error).message;
    }
    if (ctl.signal.aborted) return;
    // No model: a dictation still gets the fixes that can't change meaning, done on this PC.
    if (text === null && source === "voice" && dict) {
      const safe = findIssues(original, dict, { learned: new Set(prefs.learned), agentName: agent }).filter((i) => SAFE_LOCAL.has(i.rule) && i.fixes.length);
      const local = applyFixes(original, safe);
      if (local !== original) { text = local; note = `Cleaned up on this PC (${note ?? `${agent} didn't answer`}).`; }
    }
    if (text === null) {
      setReview({ ...start, status: "failed", note: source === "voice" ? `Couldn't clean up what you said: ${note}. It's as heard.` : `Couldn't edit it: ${note}.` });
      return;
    }
    // Keep the dictation's own ending: the model trims it.
    const chunks = diffWords(original, text);
    if (!chunks.some((c) => c.kind === "change")) { setReview({ ...start, status: "same" }); return; }
    if (source === "voice" && changedShare(chunks) > MAX_VOICE_CHANGE && original.split(/\s+/).length > 3) {
      setReview({ ...start, status: "kept", note: "The cleanup wanted to change most of it, so I kept what you said." });
      return;
    }
    const why: Record<number, string> = {};
    chunks.forEach((c, k) => {
      if (c.kind !== "change") return;
      const m = changes.find((x) => x.to.trim() && c.to.includes(x.to.trim())) ?? changes.find((x) => x.from.trim() && c.from.includes(x.from.trim()));
      if (m?.why) why[k] = m.why;
    });
    const ready: Review = { ...start, status: "ready", chunks, why, note };
    if (!place(ready, text)) {
      setReview({ ...start, status: "failed", note: "You changed the text while it was being cleaned up, so I left it." });
      return;
    }
    setReview({ ...ready, applied: text });
  }, [auth, agent, context, dict, prefs.learned, place]);

  useImperativeHandle(ref, () => ({
    reviewDictation: (before: string) => {
      const b = box.current;
      if (!b || !on || !b.value.startsWith(before)) return;
      const heard = b.value.slice(before.length);
      if (heard.trim().split(/\s+/).length < 2) return;
      void runCleanup("voice", before, heard);
    },
  }), [box, on, runCleanup]);

  const rewrite = () => {
    const b = box.current;
    if (!b || !b.value.trim()) return;
    void runCleanup("rewrite", "", b.value);
  };

  const toggleChunk = (k: number) => {
    if (!review || review.status !== "ready") return;
    const reverted = review.reverted.includes(k) ? review.reverted.filter((x) => x !== k) : [...review.reverted, k];
    const next = joinDiff(review.chunks, new Set(reverted));
    if (!place(review, next)) { setReview({ ...review, status: "failed", note: "You've edited the text since, so the changes stay as they are." }); return; }
    setReview({ ...review, reverted, applied: next });
  };
  const revertAll = () => {
    if (!review) return;
    if (review.status === "ready" && !place(review, review.original)) {
      setReview({ ...review, status: "failed", note: "You've edited the text since, so the changes stay as they are." });
      return;
    }
    setReview(null);
    box.current?.focus();
  };

  // Short notes fade on their own.
  useEffect(() => {
    if (!review || !["same", "kept", "failed"].includes(review.status)) return;
    const h = setTimeout(() => setReview((r) => (r === review ? null : r)), review.status === "same" ? 3000 : 7000);
    return () => clearTimeout(h);
  }, [review]);

  // ---- render --------------------------------------------------------------

  const counts = { spelling: 0, grammar: 0, clarity: 0 } as Record<IssueKind, number>;
  for (const i of live) counts[i.kind]++;
  const words = (value.match(/\S+/g) ?? []).length;
  const showBar = on && value.trim() && (live.length > 0 || undo || words >= 3);
  const working = review?.status === "working";

  return (
    <>
      {el && on && live.length > 0 && <Underlines el={el} value={value} issues={live} spans={spans} openId={openIssue?.id} />}
      {el && openIssue && (
        <IssueCard issue={openIssue} anchor={spans.current.get(openIssue.id) ?? null}
          onAccept={(f) => accept(openIssue, f)} onDismiss={() => dismiss(openIssue)}
          onIgnore={() => { ignoreIssue(issueKey(openIssue)); setOpen(null); }}
          onLearn={() => { learnWord(openIssue.text); setOpen(null); }}
          onRuleOff={() => { setRuleOff(openIssue.rule, true); setOpen(null); }}
          onEnter={() => clearTimeout(hideTimer.current)}
          onLeave={() => { if (!open?.pinned) hideTimer.current = setTimeout(() => setOpen((o) => (o && !o.pinned ? null : o)), 350); }} />
      )}

      {review && (
        <div data-slot="writing-review" className="dense mx-1 mb-1.5 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] px-2.5 py-2 text-xs" aria-live="polite">
          <div className="flex items-center gap-1.5 text-[hsl(var(--fg-secondary))]">
            {review.source === "voice" ? <Mic className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" /> : <Sparkles className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />}
            <span className="font-medium text-[hsl(var(--fg-primary))]">
              {review.status === "working" ? (review.source === "voice" ? "Cleaning up what you said…" : `${agent} is editing…`)
                : review.status === "ready" ? (review.source === "voice" ? "Cleaned up what you said" : `${agent}'s edit`)
                : review.status === "same" ? (review.source === "voice" ? "Heard you right: nothing to fix." : "Nothing to fix.")
                : review.status === "kept" ? "Kept what you said" : "Left as is"}
            </span>
            {review.status === "working" && <Loader2 className="h-3 w-3 animate-spin text-[hsl(var(--fg-dim))]" />}
            <span className="ml-auto flex items-center gap-1">
              {review.status === "ready" && (
                <>
                  <button type="button" onClick={revertAll} data-slot="review-revert"
                    className="rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                    <Undo2 className="mr-1 inline h-3 w-3" />{review.source === "voice" ? "Use what I said" : "Undo edit"}
                  </button>
                  <button type="button" onClick={() => { setReview(null); box.current?.focus(); }} data-slot="review-keep"
                    className="rounded-md bg-[hsl(var(--accent-base)/0.14)] px-1.5 py-0.5 text-[11px] font-medium text-[hsl(var(--accent-base))] hover:bg-[hsl(var(--accent-base)/0.22)]">
                    <Check className="mr-1 inline h-3 w-3" />Looks right
                  </button>
                </>
              )}
              {review.status === "working" && (
                <button type="button" onClick={() => { reviewCtl.current?.abort(); setReview(null); }}
                  className="rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">Skip</button>
              )}
              {review.status !== "working" && review.status !== "ready" && (
                <button type="button" onClick={() => setReview(null)} aria-label="Dismiss" className="rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-3 w-3" /></button>
              )}
            </span>
          </div>
          {review.status === "ready" && (
            <p className="mt-1.5 whitespace-pre-wrap leading-5 text-[hsl(var(--fg-secondary))]" data-slot="review-diff">
              {review.chunks.map((c, k) => c.kind === "same" ? <span key={k}>{c.text}</span> : (
                <button key={k} type="button" onClick={() => toggleChunk(k)} data-change={k}
                  title={review.reverted.includes(k) ? "Use the fix again" : `${review.why[k] ? `${review.why[k]}. ` : ""}Click to put back “${c.from.trim() || "(nothing)"}”`}
                  className="mx-px rounded px-0.5 hover:bg-[hsl(var(--border-default))]/40">
                  {review.reverted.includes(k)
                    ? <span className="text-[hsl(var(--fg-primary))]">{c.from || "∅"}<span className="ml-0.5 text-[10px] text-[hsl(var(--fg-dim))] line-through">{c.to.trim()}</span></span>
                    : <>
                        {c.from.trim() && <span className="text-[hsl(var(--fg-dim))] line-through decoration-[rgb(248_113_113)]">{c.from.trim()}</span>}
                        {c.from.trim() && c.to.trim() && " "}
                        <span className="font-medium text-[hsl(var(--accent-base))]">{c.to.trim() || "∅"}</span>
                        {/\s$/.test(c.to || c.from) ? " " : ""}
                      </>}
                </button>
              ))}
            </p>
          )}
          {review.note && review.status !== "working" && <p className="mt-1 text-[11px] text-[hsl(var(--fg-dim))]">{review.note}</p>}
          {review.status === "ready" && <p className="mt-1 text-[10px] text-[hsl(var(--fg-dim))]">Click a change to put back the original word. Nothing is sent until you press Enter.</p>}
        </div>
      )}

      {showBar && (
        <div data-slot="writing-bar" className="dense flex flex-wrap items-center gap-x-2 gap-y-1 px-2 pt-1 text-[11px] text-[hsl(var(--fg-dim))]">
          {(Object.keys(counts) as IssueKind[]).filter((k) => counts[k]).map((k) => (
            <button key={k} type="button" onMouseDown={(e) => e.preventDefault()}
              onClick={() => { const first = live.find((i) => i.kind === k); if (first) setOpen({ id: first.id, pinned: true }); }}
              className="flex items-center gap-1 rounded px-1 hover:text-[hsl(var(--fg-primary))]" title={`Show the first ${KIND_LABEL[k].toLowerCase()} suggestion`}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: ISSUE_COLOR[k] }} />
              {counts[k]} {KIND_LABEL[k].toLowerCase()}
            </button>
          ))}
          {fixable.length > 1 && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={applyAll} data-slot="apply-all"
              className="rounded px-1.5 py-px font-medium text-[hsl(var(--accent-base))] hover:bg-[hsl(var(--accent-base)/0.12)]">
              Apply all ({fixable.length})
            </button>
          )}
          {live.length === 0 && words >= 3 && !undo && <span className="flex items-center gap-1"><Check className="h-3 w-3" />No issues</span>}
          {undo && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={undoLast} data-slot="writing-undo"
              title="Put it back (Ctrl+Z works too)"
              className="flex items-center gap-1 rounded-full border border-[hsl(var(--border-default))] px-1.5 py-px text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]">
              <Undo2 className="h-3 w-3" /> Undo <span className="max-w-[14rem] truncate text-[hsl(var(--fg-dim))]">{undo.label}</span>
            </button>
          )}
          {words >= 3 && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={rewrite} disabled={working} data-slot="fix-with-agent"
              title={`${agent} fixes the grammar and wording; you see every change before sending`}
              className="ml-auto flex items-center gap-1 rounded px-1.5 py-px hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] disabled:opacity-50">
              <Sparkles className="h-3 w-3" /> Fix with {agent}
            </button>
          )}
        </div>
      )}
    </>
  );
});

const MIRROR_PROPS = [
  "boxSizing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "fontFamily", "fontSize",
  "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "textTransform", "textIndent", "wordSpacing",
  "tabSize", "textAlign", "direction",
] as const;

/** A see-through copy of the box laid over it, drawing only the underlines. */
function Underlines({ el, value, issues, spans, openId }: {
  el: HTMLTextAreaElement; value: string; issues: Issue[]; spans: React.MutableRefObject<Map<string, HTMLSpanElement>>; openId?: string;
}) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const tick = () => redraw((n) => n + 1);
    const ro = new ResizeObserver(tick);
    ro.observe(el);
    el.addEventListener("scroll", tick);
    window.addEventListener("resize", tick);
    window.addEventListener("scroll", tick, true);
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", tick);
      window.removeEventListener("resize", tick);
      window.removeEventListener("scroll", tick, true);
    };
  }, [el]);
  if (!el.isConnected) return null;
  const rect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const mirror: React.CSSProperties = {};
  for (const p of MIRROR_PROPS) (mirror as Record<string, string>)[p] = cs[p];
  const bl = parseFloat(cs.borderLeftWidth) || 0;
  const bt = parseFloat(cs.borderTopWidth) || 0;
  const pieces: React.ReactNode[] = [];
  let at = 0;
  for (const i of issues) {
    if (i.start < at) continue;
    pieces.push(value.slice(at, i.start));
    const color = ISSUE_COLOR[i.kind];
    pieces.push(
      <span key={i.id} data-issue={i.kind} ref={(n) => { if (n) spans.current.set(i.id, n); else spans.current.delete(i.id); }}
        style={{
          textDecorationLine: "underline", textDecorationColor: color, textDecorationThickness: "2px", textUnderlineOffset: "3px",
          textDecorationSkipInk: "none", background: i.id === openId ? `color-mix(in srgb, ${color} 18%, transparent)` : undefined, borderRadius: 2,
          // Whitespace-only issues (extra spaces) still need something to underline.
          whiteSpace: "pre",
        }}>{value.slice(i.start, i.end)}</span>,
    );
    at = i.end;
  }
  pieces.push(value.slice(at));
  return createPortal(
    <div aria-hidden data-slot="writing-underlines" style={{ position: "fixed", left: rect.left + bl, top: rect.top + bt, width: el.clientWidth, height: el.clientHeight, overflow: "hidden", pointerEvents: "none", zIndex: 30 }}>
      <div style={{
        ...mirror, boxSizing: "border-box", width: el.clientWidth, minHeight: el.clientHeight, margin: 0, border: 0,
        whiteSpace: "pre-wrap", overflowWrap: "break-word", color: "transparent",
        transform: `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`,
      }}>
        {pieces}{"\u200b"}
      </div>
    </div>,
    document.body,
  );
}

/** The suggestion card: the fix, why, and what else you can do. */
function IssueCard({ issue, anchor, onAccept, onDismiss, onIgnore, onLearn, onRuleOff, onEnter, onLeave }: {
  issue: Issue; anchor: HTMLSpanElement | null;
  onAccept: (fix: string) => void; onDismiss: () => void; onIgnore: () => void; onLearn: () => void; onRuleOff: () => void;
  onEnter: () => void; onLeave: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const r = anchor?.getClientRects()[0];
    const c = card.current;
    if (!r || !c) return;
    const w = c.offsetWidth;
    const h = c.offsetHeight;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    // The composer sits at the bottom: open above the word unless there's no room.
    const top = r.top - h - 8 > 8 ? r.top - h - 8 : r.bottom + 8;
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });
  const color = ISSUE_COLOR[issue.kind];
  const shown = (s: string) => (s.trim() ? s : s.length ? "␣" : "");
  return createPortal(
    <div ref={card} role="dialog" aria-label={`${KIND_LABEL[issue.kind]} suggestion`} data-slot="issue-card"
      onMouseDown={(e) => e.preventDefault()} onMouseEnter={onEnter} onMouseLeave={onLeave}
      className="dense fixed z-[62] w-max min-w-[13rem] max-w-[20rem] rounded-xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] p-2.5 text-xs shadow-2xl animate-in fade-in"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
      <div className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full" style={{ background: color }} />
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">
          {KIND_LABEL[issue.kind]}{(RULE_LABEL[issue.rule] ?? issue.rule) !== KIND_LABEL[issue.kind] ? ` · ${RULE_LABEL[issue.rule] ?? issue.rule}` : ""}
        </span>
        <button type="button" onClick={onDismiss} aria-label="Close (Esc)" title="Close (Esc)" className="ml-auto rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-3 w-3" /></button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {issue.fixes.length ? issue.fixes.map((f, k) => (
          <button key={f + k} type="button" onClick={() => onAccept(f)} data-slot={k === 0 ? "issue-accept" : undefined}
            className={`rounded-md px-2 py-1 text-sm ${k === 0 ? "bg-[hsl(var(--accent-base))] font-medium text-white hover:opacity-90" : "border border-[hsl(var(--border-default))] text-[hsl(var(--fg-primary))] hover:bg-[hsl(var(--border-default))]/40"}`}>
            {f === "" ? <>Remove <span className="line-through opacity-80">{issue.text.trim()}</span></> : shown(f)}
          </button>
        )) : <span className="text-sm italic text-[hsl(var(--fg-secondary))]">No suggestion</span>}
        {issue.fixes.length > 0 && <span className="text-[10px] text-[hsl(var(--fg-dim))]">Tab</span>}
      </div>
      <p className="mt-1.5 text-[11px] leading-4 text-[hsl(var(--fg-secondary))]">{issue.reason}</p>
      <div className="mt-2 flex items-center gap-1 border-t border-[hsl(var(--border-default))] pt-1.5 text-[11px]">
        <button type="button" onClick={onIgnore} title="Don't flag this again" className="rounded px-1.5 py-0.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">Ignore</button>
        {issue.kind === "spelling" && issue.rule === "spelling" ? (
          <button type="button" onClick={onLearn} data-slot="issue-learn" title={`Never flag “${issue.text}” again`} className="rounded px-1.5 py-0.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">Add to dictionary</button>
        ) : (
          <button type="button" onClick={onRuleOff} title="Stop checking for this (Settings › Autocorrect brings it back)" className="rounded px-1.5 py-0.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">Turn off this check</button>
        )}
        <span className="ml-auto text-[10px] text-[hsl(var(--fg-dim))]">Esc</span>
      </div>
    </div>,
    document.body,
  );
}
