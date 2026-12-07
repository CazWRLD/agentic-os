"use client";

/**
 * Autocorrect for every plain text box in the Console.
 *
 * Mounted once in the root layout. It listens at the document level, so text
 * boxes need no wiring. Rules that keep it out of the way:
 *   - it only acts when a space or line break is typed, never mid-word;
 *   - it only fixes a word when one answer clearly wins, and otherwise
 *     underlines it with a suggestion that Tab accepts;
 *   - Backspace or Ctrl+Z right after a fix puts the typed word back, and that
 *     word is never corrected again;
 *   - code, URLs, paths, commands, ALL-CAPS, names and learned words are left
 *     alone, as are search, URL and monospace fields;
 *   - a box opts out with data-autocorrect="off" (on it or an ancestor).
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { check, inCode, isKnown, pairFix, startsSentence, wordBefore, WORD_RE, type Dict } from "@/lib/autocorrect/engine";
import { loadDict as fetchDict } from "@/lib/autocorrect/load-dict";
import { AUTOCORRECT_PREFS_EVENT, learnWord, loadAutocorrectPrefs, noteSent, type AutocorrectPrefs } from "@/lib/autocorrect/prefs";

type Field = HTMLTextAreaElement | HTMLInputElement;

type Mark = {
  el: Field;
  start: number;
  end: number;
  /** The text the range must still hold for the mark to stay. */
  text: string;
  kind: "fix" | "suggest";
  /** fix: the word as typed. suggest: the proposed word. */
  other: string;
  id: number;
};

const SKIP_HINT = /search|filter|url|link|path|token|api key|password|email|username|command|regex/i;

function eligible(t: EventTarget | null): t is Field {
  if (t instanceof HTMLTextAreaElement) { /* ok */ }
  else if (t instanceof HTMLInputElement) { if (t.type !== "text") return false; }
  else return false;
  if (t.readOnly || t.disabled) return false;
  if (t.closest('[data-autocorrect="off"]')) return false;
  if (t.getAttribute("spellcheck") === "false" || t.getAttribute("autocorrect") === "off") return false;
  if (/\bfont-mono\b/.test(t.className)) return false;
  const hint = `${t.placeholder} ${t.getAttribute("aria-label") ?? ""} ${t.name}`;
  return !SKIP_HINT.test(hint);
}

/** Replace a range the way typing would, so the browser's own undo still works. */
export function replaceRange(el: Field, start: number, end: number, text: string, caret: number) {
  el.focus();
  el.setSelectionRange(start, end);
  let ok = false;
  try { ok = document.execCommand("insertText", false, text); } catch { ok = false; }
  if (!ok || el.value.slice(start, start + text.length) !== text) {
    el.setRangeText(text, start, end, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  el.setSelectionRange(caret, caret);
}

export function Autocorrect({ agent }: { agent: string }) {
  const [mark, setMark] = useState<Mark | null>(null);
  const [announce, setAnnounce] = useState("");
  const markRef = useRef<Mark | null>(null);
  markRef.current = mark;
  /** Puts the last fix back (the "Undo" on the note), when that's still possible. */
  const undoNow = useRef<() => void>(() => {});

  useEffect(() => {
    let dict: Dict | null = null;
    let loading = false;
    let prefs: AutocorrectPrefs = loadAutocorrectPrefs();
    let learned = new Set(prefs.learned);
    let busy = false;
    let seq = 0;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    /** The last fix, undoable while the caret sits right after it and nothing else was typed. */
    let undo: { el: Field; start: number; from: string; to: string; caret: number; words: string[] } | null = null;
    /** Where the last fixed word sits, and what was typed, for pair rules ("fo course"). */
    let lastFix: { el: Field; start: number; from: string } | null = null;
    /** Text of a field as Enter was pressed, to learn words from a sent message. */
    let pendingSend: { el: Field; value: string } | null = null;

    const reload = () => { prefs = loadAutocorrectPrefs(); learned = new Set(prefs.learned); };
    const loadDict = () => {
      if (dict || loading) return;
      loading = true;
      fetchDict().then((d) => { dict = d; }).catch(() => { loading = false; });
    };

    const show = (m: Omit<Mark, "id">, ms: number) => {
      const next = { ...m, id: ++seq };
      setMark(next);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => setMark((cur) => (cur?.id === next.id ? null : cur)), ms);
    };
    const clearMark = () => { clearTimeout(hideTimer); setMark(null); };

    const onFocusIn = (e: FocusEvent) => { if (prefs.mode !== "off" && eligible(e.target)) loadDict(); };

    const onInput = (ev: Event) => {
      if (busy) return;
      const el = ev.target;
      if (!eligible(el)) return;
      const e = ev as InputEvent;
      // Typing on ends the Backspace undo; the note's Undo button keeps working while the fix is still there.
      if (undo) undo = { ...undo, caret: -1 };
      const m = markRef.current;
      if (m && m.el === el && el.value.slice(m.start, m.end) !== m.text) clearMark();
      if (e.isComposing || prefs.mode === "off" || !dict) return;
      const spaced = (e.inputType === "insertText" && !!e.data && /\s$/.test(e.data))
        || e.inputType === "insertLineBreak" || e.inputType === "insertParagraph";
      if (!spaced) return;

      const text = el.value;
      const caret = el.selectionStart ?? -1;
      if (caret < 1 || caret !== el.selectionEnd) return;
      // Never split or touch a word the caret is inside.
      if (caret < text.length && !/\s/.test(text[caret])) return;
      const tok = wordBefore(text, caret);
      if (!tok) return;
      // Only the space that just finished the word: "word, " but not "word  ".
      if (!/^[.,!?;:)"'\]]*\s$/.test(text.slice(tok.end, caret))) return;
      if (inCode(text, tok.start)) return;

      const d = dict;
      const verdict = check(tok.word, d, { sentenceStart: startsSentence(text, tok.start), learned, agentName: agent });
      const word = verdict?.kind === "fix" ? verdict.to : tok.word;

      // A real word that is a typo next to this one ("statues check").
      let prev = wordBefore(text, tok.start);
      if (prev && (!/^\s+$/.test(text.slice(prev.end, tok.start)) || inCode(text, prev.start) || learned.has(prev.word.toLowerCase()))) prev = null;
      const fixedFrom = prev && lastFix && lastFix.el === el && lastFix.start === prev.start ? lastFix.from : undefined;
      const prevFix = prev ? pairFix(prev.word, word, fixedFrom) : null;

      if (prefs.mode === "suggest" || verdict?.kind === "suggest") {
        // A box with the full writing check (the Chat composer) underlines it there instead.
        if (!verdict || el.closest("[data-writing-check]")) return;
        show({ el, start: tok.start, end: tok.end, text: tok.word, kind: "suggest", other: verdict.to }, 6000);
        return;
      }
      if (!verdict && !prevFix) return;

      const start = prevFix && prev ? prev.start : tok.start;
      const original = text.slice(start, tok.end);
      const replacement = (prevFix && prev ? prevFix + text.slice(prev.end, tok.start) : "") + word;
      const newCaret = caret + replacement.length - original.length;
      const typed = [verdict ? tok.word : null, prevFix && prev ? (fixedFrom ?? prev.word) : null].filter(Boolean) as string[];

      queueMicrotask(() => {
        // The person kept typing, or something else changed the box: leave it.
        if (el.value !== text || el.selectionStart !== caret || el.selectionEnd !== caret || document.activeElement !== el) return;
        busy = true;
        try { replaceRange(el, start, tok.end, replacement, newCaret); } finally { busy = false; }
        undo = { el, start, from: original, to: replacement, caret: newCaret, words: typed };
        const wordStart = start + replacement.length - word.length;
        lastFix = verdict ? { el, start: wordStart, from: tok.word } : null;
        const from = prevFix && !verdict ? (fixedFrom ?? prev!.word) : tok.word;
        const markStart = prevFix && !verdict ? start : wordStart;
        const markText = prevFix && !verdict ? prevFix : word;
        show({ el, start: markStart, end: markStart + markText.length, text: markText, kind: "fix", other: from }, 5000);
        setAnnounce(`Changed ${from} to ${markText}. Backspace puts it back.`);
      });
    };

    /** Put the last fix back and keep the typed word from now on. */
    const putBack = (el: Field, u: NonNullable<typeof undo>) => {
      undo = null;
      lastFix = null;
      busy = true;
      try { replaceRange(el, u.start, u.start + u.to.length, u.from, u.caret + u.from.length - u.to.length); } finally { busy = false; }
      for (const w of u.words) learnWord(w);
      clearMark();
      setAnnounce(`Kept ${u.words.join(" and ")}.`);
    };
    undoNow.current = () => {
      const u = undo;
      if (u && u.el.isConnected && u.el.value.slice(u.start, u.start + u.to.length) === u.to) putBack(u.el, u);
      else clearMark();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target;
      if (!eligible(el)) return;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) pendingSend = { el, value: el.value };

      const isUndo = (e.key === "Backspace" && !e.ctrlKey && !e.altKey && !e.metaKey)
        || ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z");
      if (isUndo && undo && undo.el === el && el.selectionStart === undo.caret && el.selectionEnd === undo.caret
        && el.value.slice(undo.start, undo.start + undo.to.length) === undo.to) {
        e.preventDefault();
        putBack(el, undo);
        return;
      }
      if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey) return;
      const m = markRef.current;
      if (!m || m.kind !== "suggest" || m.el !== el || el.value.slice(m.start, m.end) !== m.text) return;
      e.preventDefault();
      const caret = el.selectionStart ?? m.end;
      const shift = m.other.length - m.text.length;
      busy = true;
      try { replaceRange(el, m.start, m.end, m.other, caret >= m.end ? caret + shift : caret); } finally { busy = false; }
      const after = (el.selectionStart ?? 0);
      undo = { el, start: m.start, from: m.text, to: m.other, caret: after, words: [m.text] };
      show({ el, start: m.start, end: m.start + m.other.length, text: m.other, kind: "fix", other: m.text }, 2600);
    };

    // After the page handled Enter: a prevented Enter in a textarea, or any
    // Enter in a one-line box, sent the message. Learn its unknown words.
    const onKeyDownAfter = (e: KeyboardEvent) => {
      const p = pendingSend;
      pendingSend = null;
      if (!p || e.key !== "Enter" || p.el !== e.target || !dict) return;
      if (p.el instanceof HTMLTextAreaElement && !e.defaultPrevented) return;
      const d = dict;
      const words: string[] = [];
      let pos = 0;
      for (const chunk of p.value.split(/(\s+)/)) {
        const w = chunk.replace(/^[("'\[]+|[.,!?;:)"'\]]+$/g, "");
        if (w && WORD_RE.test(w) && w === w.toLowerCase() && !inCode(p.value, pos) && !isKnown(w, d, { learned, agentName: agent })) words.push(w);
        pos += chunk.length;
      }
      if (words.length) noteSent(words);
    };

    const onSelection = () => {
      // Moving the caret ends the chance to undo with Backspace (the note's Undo still works while it shows).
      if (undo && document.activeElement === undo.el && undo.el.selectionStart !== undo.caret) undo = { ...undo, caret: -1 };
    };

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keydown", onKeyDownAfter);
    document.addEventListener("selectionchange", onSelection);
    window.addEventListener(AUTOCORRECT_PREFS_EVENT, reload);
    window.addEventListener("storage", reload);
    if (prefs.mode !== "off" && eligible(document.activeElement)) loadDict();
    return () => {
      clearTimeout(hideTimer);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keydown", onKeyDownAfter);
      document.removeEventListener("selectionchange", onSelection);
      window.removeEventListener(AUTOCORRECT_PREFS_EVENT, reload);
      window.removeEventListener("storage", reload);
    };
  }, [agent]);

  return (
    <>
      {mark && <Underline mark={mark} onUndo={() => undoNow.current()} />}
      <span aria-live="polite" className="sr-only">{announce}</span>
    </>
  );
}

const MIRROR_PROPS = [
  "boxSizing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "fontFamily", "fontSize",
  "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "textTransform", "textIndent", "wordSpacing",
  "tabSize", "textAlign", "direction",
] as const;

/**
 * A see-through copy of the text box laid over it, with only the changed word
 * drawn: an underline, plus a small note above it.
 */
function Underline({ mark, onUndo }: { mark: Mark; onUndo: () => void }) {
  const { el } = mark;
  const word = useRef<HTMLSpanElement>(null);
  const [, redraw] = useState(0);
  const [note, setNote] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const tick = () => redraw((n) => n + 1);
    el.addEventListener("scroll", tick);
    el.addEventListener("input", tick);
    window.addEventListener("resize", tick);
    window.addEventListener("scroll", tick, true);
    return () => {
      el.removeEventListener("scroll", tick);
      el.removeEventListener("input", tick);
      window.removeEventListener("resize", tick);
      window.removeEventListener("scroll", tick, true);
    };
  }, [el]);

  useLayoutEffect(() => {
    const r = word.current?.getBoundingClientRect();
    if (!r || !r.width) { setNote(null); return; }
    const top = r.top - 20 < 4 ? r.bottom + 4 : r.top - 20;
    setNote((n) => (n && n.left === r.left && n.top === top ? n : { left: r.left, top }));
  });

  if (!el.isConnected) return null;
  const rect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const bl = parseFloat(cs.borderLeftWidth) || 0;
  const bt = parseFloat(cs.borderTopWidth) || 0;
  const mirror: React.CSSProperties = {};
  for (const p of MIRROR_PROPS) (mirror as Record<string, string>)[p] = cs[p];
  const isArea = el instanceof HTMLTextAreaElement;
  const text = el.value;
  const color = mark.kind === "fix" ? "hsl(var(--accent-base))" : "rgb(251 191 36)";

  return createPortal(
    <>
      <div aria-hidden style={{ position: "fixed", left: rect.left + bl, top: rect.top + bt, width: el.clientWidth, height: el.clientHeight, overflow: "hidden", pointerEvents: "none", zIndex: 60 }}>
        <div style={{
          ...mirror, boxSizing: "border-box", width: el.clientWidth, minHeight: el.clientHeight, margin: 0, border: 0,
          whiteSpace: isArea ? "pre-wrap" : "pre", overflowWrap: isArea ? "break-word" : "normal", color: "transparent",
          transform: `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`,
        }}>
          {text.slice(0, mark.start)}
          <span ref={word} style={{
            textDecorationLine: "underline", textDecorationStyle: mark.kind === "fix" ? "solid" : "dotted",
            textDecorationColor: color, textDecorationThickness: mark.kind === "fix" ? "1.5px" : "2px", textUnderlineOffset: "3px",
          }}>{text.slice(mark.start, mark.end)}</span>
          {text.slice(mark.end)}{"​"}
        </div>
      </div>
      {note && (mark.kind === "fix" ? (
        // The "undo autocorrect" chip: click Undo (or Backspace / Ctrl+Z right away) to put the typed word back.
        <div data-slot="autocorrect-undo" className="dense fixed z-[61] flex items-center gap-1 whitespace-nowrap rounded border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] py-px pl-1.5 pr-px text-[10px] leading-4 text-[hsl(var(--fg-dim))] shadow-sm animate-in fade-in"
          style={{ left: note.left, top: note.top }} onMouseDown={(e) => e.preventDefault()}>
          <span>was <span className="text-[hsl(var(--fg-primary))]">{mark.other}</span></span>
          <button type="button" onClick={onUndo} title="Put back what you typed (Backspace or Ctrl+Z right after works too)"
            className="rounded px-1 font-medium text-[hsl(var(--accent-base))] hover:bg-[hsl(var(--accent-base)/0.12)]">Undo</button>
        </div>
      ) : (
        <div aria-hidden className="pointer-events-none fixed z-[61] whitespace-nowrap rounded border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-1.5 py-px text-[10px] leading-4 text-[hsl(var(--fg-dim))] shadow-sm animate-in fade-in"
          style={{ left: note.left, top: note.top }}>
          <span className="text-[hsl(var(--fg-primary))]">{mark.other}</span>? · Tab fixes
        </div>
      ))}
    </>,
    document.body,
  );
}
