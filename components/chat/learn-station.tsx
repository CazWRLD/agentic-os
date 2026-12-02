"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkPlus, BookOpen, Check, Clock, ExternalLink, GraduationCap, Highlighter, History, Loader2,
  MessageSquareQuote, Plus, Save, Sparkles, X,
} from "lucide-react";
import { Markdown } from "./markdown";
import { LEARN_PROMPTS, hostOf, type Learning } from "./use-learning";
import type { BrowserTab } from "./browser-panel";

/**
 * The Learning Station: Chat plus the browser panel, set up for learning
 * together. The assistant reads the page you're on, the Reader view lets you
 * highlight any passage and ask about it, and notes go to Memory.
 */

// ---- Reader view (inside the browser panel) ----------------------------------

export function ReaderView({ learning, tab, onLink, onAsk }: {
  learning: Learning;
  tab: BrowserTab;
  onLink: (url: string) => void;
  onAsk: (quote: string, prompt?: string) => void;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [sel, setSel] = useState<{ text: string; x: number; y: number } | null>(null);
  const [kept, setKept] = useState(false);
  const page = learning.page?.url === tab.url ? learning.page : null;

  useEffect(() => { box.current?.scrollTo({ top: 0 }); setSel(null); }, [tab.url]);

  const onUp = useCallback(() => {
    const s = window.getSelection();
    const text = s?.toString().trim() ?? "";
    const el = box.current;
    if (!s || !el || text.length < 3 || !s.rangeCount || !el.contains(s.anchorNode)) { setSel(null); return; }
    const r = s.getRangeAt(0).getBoundingClientRect();
    const b = el.getBoundingClientRect();
    setKept(false);
    setSel({ text, x: Math.min(Math.max(r.left + r.width / 2 - b.left, 150), b.width - 150), y: r.top - b.top + el.scrollTop });
  }, []);

  if (!page || page.loading) {
    return <p className="m-auto flex items-center gap-2 text-xs text-[hsl(var(--fg-dim))]"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading {hostOf(tab.url)}…</p>;
  }
  if (page.error || !page.data) {
    return (
      <div className="m-auto max-w-sm rounded-lg border border-[hsl(var(--border-default))] p-5 text-center text-sm">
        <BookOpen className="mx-auto mb-2 h-6 w-6 text-amber-400" />
        <p className="mb-1 font-medium">Couldn&apos;t read this page</p>
        <p className="mb-4 text-xs text-[hsl(var(--fg-dim))]">{page.error}</p>
        <div className="flex justify-center gap-2">
          {tab.embeddable !== false && (
            <button type="button" onClick={() => learning.setReader(false)} className="rounded-md border border-[hsl(var(--border-default))] px-3 py-1.5 text-xs hover:bg-[hsl(var(--border-default))]/40">Show the live page</button>
          )}
          <a href={tab.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-500/25">
            <ExternalLink className="h-3.5 w-3.5" /> Open in a new window
          </a>
        </div>
      </div>
    );
  }
  const p = page.data;
  const minutes = Math.max(1, Math.round(p.words / 230));
  return (
    <div ref={box} onMouseUp={onUp} onKeyUp={onUp} className="relative h-full w-full overflow-y-auto bg-[hsl(var(--bg-page))]">
      <article className="mx-auto max-w-[68ch] px-6 py-6">
        <p className="mb-1 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">
          <span className="truncate">{hostOf(p.url).split("/")[0]}</span>·<span className="flex shrink-0 items-center gap-1"><Clock className="h-3 w-3" />{minutes} min read</span>
          {tab.embeddable === false && <span className="shrink-0 normal-case tracking-normal">· this site can&apos;t be shown live here</span>}
        </p>
        <h1 className="mb-2 text-2xl font-semibold leading-tight tracking-tight text-[hsl(var(--fg-primary))]">{p.title}</h1>
        {p.description && <p className="mb-4 text-sm text-[hsl(var(--fg-secondary))]">{p.description}</p>}
        <p className="mb-5 flex items-center gap-1.5 rounded-lg bg-[hsl(var(--accent-base)/0.08)] px-3 py-2 text-xs text-[hsl(var(--fg-secondary))]">
          <Highlighter className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
          Select any passage to ask about it or save it as a highlight.
        </p>
        <div className="reader text-[15px] leading-7 [&_.chat-md]:text-[15px] [&_.chat-md]:leading-7">
          <Markdown text={p.text} onLink={onLink} />
        </div>
        {p.cut && <p className="mt-6 text-xs text-[hsl(var(--fg-dim))]">The page goes on; open it in a new window for the rest.</p>}
      </article>

      {sel && (
        <div className="dense absolute z-10 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 whitespace-nowrap rounded-lg border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] p-1 text-xs shadow-2xl"
          style={{ left: sel.x, top: sel.y - 6 }} onMouseUp={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => { onAsk(sel.text, "Explain this part in plain words."); setSel(null); }}
            className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[hsl(var(--accent-base)/0.12)]"><Sparkles className="h-3.5 w-3.5 text-[hsl(var(--accent-base))]" /> Explain</button>
          <button type="button" onClick={() => { onAsk(sel.text); setSel(null); }}
            className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[hsl(var(--accent-base)/0.12)]"><MessageSquareQuote className="h-3.5 w-3.5" /> Ask about this</button>
          <button type="button" onClick={() => { learning.highlight(sel.text); setKept(true); setTimeout(() => setSel(null), 700); window.getSelection()?.removeAllRanges(); }}
            className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[hsl(var(--accent-base)/0.12)]">
            {kept ? <><Check className="h-3.5 w-3.5 text-[hsl(var(--status-ok))]" /> Saved</> : <><Highlighter className="h-3.5 w-3.5" /> Highlight</>}
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Learn bar (top of the conversation) --------------------------------------

export function LearnBar({ learning, agent, running, onPrompt, onOpen, onExit }: {
  learning: Learning;
  agent: string;
  running: boolean;
  onPrompt: (prompt: string) => void;
  onOpen: (url: string) => void;
  onExit: () => void;
}) {
  const [showSession, setShowSession] = useState(false);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | string>("idle");
  const p = learning.page;
  const s = learning.session;
  const reading = p?.data?.title ?? (p ? hostOf(p.url) : null);

  const saveSession = async () => {
    setSaving("saving");
    try {
      const n = learning.sessionNote();
      await learning.save(n.title, n.text);
      setSaving("saved");
      setTimeout(() => setSaving("idle"), 2500);
    } catch (e) { setSaving((e as Error).message); }
  };

  return (
    <div className="relative shrink-0 border-b border-[hsl(var(--border-default))] bg-[hsl(var(--accent-base)/0.05)] px-3 py-2">
      <div className="flex items-center gap-2 text-xs">
        <GraduationCap className="h-4 w-4 shrink-0 text-[hsl(var(--accent-base))]" />
        <span className="shrink-0 font-medium text-[hsl(var(--fg-primary))]">Learning Station</span>
        <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-dim))]">
          {p?.loading ? "Reading the page…" : reading ? <>{agent} is reading: <span className="text-[hsl(var(--fg-secondary))]">{reading}</span></> : "Open a page or a topic to start"}
        </span>
        <button type="button" onClick={() => setShowSession((v) => !v)} aria-expanded={showSession}
          className="dense flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40">
          <History className="h-3.5 w-3.5" /> Session
          <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">{s.pages.length}·{s.highlights.length}</span>
        </button>
        <button type="button" onClick={onExit} title="Leave the Learning Station" aria-label="Leave the Learning Station"
          className="dense shrink-0 rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><X className="h-3.5 w-3.5" /></button>
      </div>

      <div className="dense mt-2 flex flex-wrap gap-1.5">
        {LEARN_PROMPTS.map((q) => (
          <button key={q.key} type="button" disabled={running || (!p && q.key !== "next")} onClick={() => onPrompt(q.prompt)}
            title={!p && q.key !== "next" ? "Open a page first" : q.prompt}
            className="rounded-full border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-2.5 py-1 text-[11px] text-[hsl(var(--fg-secondary))] transition-colors hover:border-[hsl(var(--accent-base)/0.5)] hover:text-[hsl(var(--fg-primary))] disabled:opacity-40">
            {q.label}
          </button>
        ))}
      </div>

      {showSession && <div aria-hidden className="fixed inset-0 z-20" onClick={() => setShowSession(false)} />}
      {showSession && (
        <div className="dense absolute left-3 right-3 top-full z-30 mt-1 max-h-[60vh] overflow-y-auto rounded-xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] p-3 text-xs shadow-2xl">
          <div className="mb-2 flex items-center gap-2">
            <p className="flex-1 font-medium text-[hsl(var(--fg-primary))]">
              This session <span className="font-normal text-[hsl(var(--fg-dim))]">since {new Date(s.started).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
            </p>
            <button type="button" onClick={() => void saveSession()} disabled={saving === "saving" || (!s.pages.length && !s.highlights.length)}
              className="flex items-center gap-1 rounded-md bg-[hsl(var(--accent-base))] px-2 py-1 text-white disabled:opacity-50">
              {saving === "saving" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saving === "saved" ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
              {saving === "saved" ? "Saved to Memory" : "Save session to Memory"}
            </button>
            <button type="button" onClick={() => { learning.newSession(); setSaving("idle"); }} title="Start a new session (clears this list)"
              className="flex items-center gap-1 rounded-md border border-[hsl(var(--border-default))] px-2 py-1 hover:bg-[hsl(var(--border-default))]/40"><Plus className="h-3.5 w-3.5" /> New</button>
          </div>
          {saving !== "idle" && saving !== "saving" && saving !== "saved" && <p className="mb-2 text-[hsl(var(--status-err))]">Couldn&apos;t save: {saving}</p>}

          <p className="mb-1 mt-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">Pages ({s.pages.length})</p>
          {s.pages.length === 0 && <p className="text-[hsl(var(--fg-dim))]">Pages you read here are listed as you go.</p>}
          <ul>
            {[...s.pages].reverse().map((v) => (
              <li key={v.url}>
                <button type="button" onClick={() => { onOpen(v.url); setShowSession(false); }} title={v.url}
                  className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-[hsl(var(--border-default))]/40">
                  <BookOpen className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))]" />
                  <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-secondary))]">{v.title}</span>
                  <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--fg-dim))]">{new Date(v.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
                </button>
              </li>
            ))}
          </ul>

          <p className="mb-1 mt-3 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">Highlights ({s.highlights.length})</p>
          {s.highlights.length === 0 && <p className="text-[hsl(var(--fg-dim))]">Select text in the Reader view and pick Highlight.</p>}
          <ul className="space-y-1.5">
            {[...s.highlights].reverse().map((h) => (
              <li key={h.at} className="group flex gap-2 rounded-md border-l-2 border-[hsl(var(--accent-base)/0.6)] py-0.5 pl-2">
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-3 text-[hsl(var(--fg-primary))]">{h.text}</span>
                  <span className="block truncate text-[10px] text-[hsl(var(--fg-dim))]">{h.title}</span>
                </span>
                <button type="button" onClick={() => learning.removeHighlight(h.at)} aria-label="Remove highlight"
                  className="h-fit rounded p-0.5 text-[hsl(var(--fg-dim))] opacity-0 hover:text-[hsl(var(--status-err))] group-hover:opacity-100"><X className="h-3 w-3" /></button>
              </li>
            ))}
          </ul>

          {s.saved.length > 0 && (
            <>
              <p className="mb-1 mt-3 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">Saved to Memory ({s.saved.length})</p>
              <ul>{s.saved.map((n) => <li key={n.at} className="flex items-center gap-1.5 py-0.5 text-[hsl(var(--fg-secondary))]"><Check className="h-3 w-3 text-[hsl(var(--status-ok))]" />{n.title}</li>)}</ul>
              <a href="/memory" className="mt-1 inline-block text-[hsl(var(--accent-base))] hover:underline">Open Memory</a>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---- Empty state and Save button ---------------------------------------------

export function LearnEmpty({ agent, onPick, onTopic }: { agent: string; onPick: (s: string) => void; onTopic: (t: string) => void }) {
  const [topic, setTopic] = useState("");
  const picks = [
    "Teach me how compound interest works, with a page to read",
    "I want to understand how large language models work. Where do I start?",
    "Find me a good beginner guide to SEO and walk me through it",
  ];
  return (
    <div className="py-10 text-center">
      <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-[hsl(var(--accent-base)/0.12)]"><GraduationCap className="h-6 w-6 text-[hsl(var(--accent-base))]" /></span>
      <p className="mt-4 text-xl font-semibold tracking-tight">What do you want to learn?</p>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-[hsl(var(--fg-dim))]">
        Browse on the right and {agent} reads along. Ask about any page, highlight a passage, get quizzed, and keep notes in Memory.
      </p>
      <form onSubmit={(e) => { e.preventDefault(); if (topic.trim()) { onTopic(topic.trim()); setTopic(""); } }}
        className="mx-auto mt-6 flex max-w-md items-center gap-2 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-1.5 focus-within:border-[hsl(var(--accent-base)/0.6)]">
        <BookOpen className="ml-1.5 h-4 w-4 shrink-0 text-[hsl(var(--fg-dim))]" />
        <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="A topic or an address, like photosynthesis" aria-label="Topic or address"
          className="min-w-0 flex-1 bg-transparent px-1 py-1.5 text-sm outline-none placeholder:text-[hsl(var(--fg-dim))]" />
        <button type="submit" disabled={!topic.trim()} className="rounded-lg bg-[hsl(var(--accent-base))] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">Open</button>
      </form>
      <div className="mx-auto mt-5 flex max-w-xl flex-col gap-2 text-left">
        {picks.map((s) => (
          <button key={s} type="button" onClick={() => onPick(s)}
            className="rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-3 py-2 text-sm text-[hsl(var(--fg-secondary))] transition-colors hover:border-[hsl(var(--accent-base)/0.4)] hover:text-[hsl(var(--fg-primary))]">
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

/** "Save to Memory" under a reply, in the Learning Station. */
export function SaveNoteButton({ text, title, onSave }: { text: string; title: string; onSave: (title: string, text: string) => Promise<void> }) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  return (
    <button type="button" disabled={state === "saving" || state === "saved"}
      onClick={async () => { setState("saving"); try { await onSave(title, text); setState("saved"); } catch { setState("error"); } }}
      className="dense flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] disabled:hover:bg-transparent">
      {state === "saving" ? <Loader2 className="h-3 w-3 animate-spin" /> : state === "saved" ? <Check className="h-3 w-3 text-[hsl(var(--status-ok))]" /> : <BookmarkPlus className="h-3 w-3" />}
      {state === "saved" ? "Saved to Memory" : state === "error" ? "Couldn't save. Try again" : "Save to Memory"}
    </button>
  );
}
