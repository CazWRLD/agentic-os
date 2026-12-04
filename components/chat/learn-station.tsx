"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkPlus, BookOpen, Check, Clock, ExternalLink, Film, Eye, Pause, Play, Square, MonitorUp, Volume2, VolumeX, GraduationCap, Highlighter, History, Loader2,
  MessageSquareQuote, Plus, Save, Sparkles, X,
} from "lucide-react";
import { Markdown } from "./markdown";
import { LEARN_PROMPTS, VIDEO_PROMPTS, clock, hostOf, youtubeId, type Learning, type LearnVideo } from "./use-learning";
import type { BrowserTab } from "./browser-panel";
import { PACES, type Watch } from "./use-watch";

/**
 * The Learning Station: Chat plus the browser panel, set up for learning
 * together. The assistant reads the page you're on, the Reader view lets you
 * highlight any passage and ask about it, and notes go to Memory.
 */

// ---- Reader view (inside the browser panel) ----------------------------------

/** How a video view talks to the panel when YouTube won't play the video inside it. */
export type PlayerHooks = {
  /** Where the real window should sit (the player's spot), read by the panel. */
  slot: React.MutableRefObject<(() => DOMRect | null) | null>;
  /** YouTube refused the embed player. */
  onRefused: () => void;
  /** Open (or bring back) the video's real window. */
  onOpen: () => void;
};

export function ReaderView({ learning, tab, onLink, onAsk, player }: {
  learning: Learning;
  tab: BrowserTab;
  onLink: (url: string) => void;
  onAsk: (quote: string, prompt?: string) => void;
  player?: PlayerHooks;
}) {
  const windowed = player && tab.noEmbed ? { hooks: player, popped: tab.popped } : undefined;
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

  // A YouTube video plays right away; the transcript fills in when it arrives (a long or live video can take a while).
  const ytId = youtubeId(tab.url);
  if (ytId && !page?.video) {
    const pending = !page || page.loading ? "Getting the transcript…" : (page.error ?? "There's no transcript for this one.");
    return (
      <div className="relative h-full w-full overflow-y-auto bg-[hsl(var(--bg-page))]">
        <VideoView video={{ id: ytId, url: tab.url, title: "", chapters: [], transcript: [], youtube: ytId }} learning={learning} pending={pending} autoplay={tab.by === "agent"} player={player} windowed={windowed} />
      </div>
    );
  }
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
      {page.video ? <VideoView video={page.video} learning={learning} autoplay={tab.by === "agent"} player={player} windowed={windowed} /> : (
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
      )}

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

// ---- A video in its own window ----------------------------------------------------
/**
 * The player's spot, for a video YouTube won't play inside the panel. The real window is laid
 * exactly over it (title bar, YouTube's top bar, then the player), and the transcript stays below.
 */
function WindowSlot({ hooks, popped }: { hooks: PlayerHooks; popped?: boolean | "opening" }) {
  const el = useRef<HTMLDivElement | null>(null);
  const [h, setH] = useState(360);
  useEffect(() => {
    const box = el.current;
    if (!box) return;
    // The window's title bar (~32px) and YouTube's top bar (~56px) sit above a 16:9 player.
    const size = () => setH(Math.round(box.clientWidth * 9 / 16 + 90));
    size();
    const ro = new ResizeObserver(size);
    ro.observe(box);
    const get = () => el.current?.getBoundingClientRect() ?? null;
    hooks.slot.current = get;
    return () => { ro.disconnect(); if (hooks.slot.current === get) hooks.slot.current = null; };
  }, [hooks.slot]);
  // Coming back to the video: open its window again if it isn't open, once per visit.
  const opened = useRef(false);
  const open = hooks.onOpen;
  useEffect(() => {
    if (opened.current || popped) return;
    opened.current = true;
    open();
  }, [popped, open]);
  return (
    <div ref={el} style={{ height: h }} className="sticky top-0 z-[5] flex items-center justify-center bg-black px-6 text-center text-xs text-zinc-400">
      {popped === true ? (
        <span>YouTube won&apos;t play this video inside the panel, so it&apos;s playing in its own window right here.</span>
      ) : popped === "opening" ? (
        <span className="flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Opening the video…</span>
      ) : (
        <button type="button" onClick={open} className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500/15 px-3 py-1.5 text-cyan-300 hover:bg-cyan-500/25">
          <Film className="h-3.5 w-3.5" /> YouTube won&apos;t play this one here. Play it in its own window
        </button>
      )}
    </div>
  );
}

// ---- Video view: player, chapters, live transcript ----------------------------

function VideoView({ video, learning, pending, autoplay, player, windowed }: {
  video: LearnVideo; learning: Learning; pending?: string; autoplay?: boolean;
  player?: PlayerHooks;
  /** YouTube won't play this one in the panel: it plays in a real window laid over the player's spot. */
  windowed?: { hooks: PlayerHooks; popped?: boolean | "opening" };
}) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const refused = useRef(player?.onRefused);
  refused.current = player?.onRefused;
  const list = useRef<HTMLOListElement | null>(null);
  const [at, setAt] = useState(0);
  const [follow, setFollow] = useState(true);
  const { videoAt, seekRef } = learning;

  // The YouTube player reports its time over postMessage once we say we're listening.
  useEffect(() => {
    if (!video.youtube) return;
    const onMsg = (e: MessageEvent) => {
      if (!/youtube(-nocookie)?\.com$/.test(new URL(e.origin).hostname)) return;
      try {
        const d = (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as { event?: string; info?: unknown };
        // YouTube won't play it inside another page (music videos often refuse): hand it to a real window.
        if (d.event === "onError" && e.source === frame.current?.contentWindow && [2, 5, 100, 101, 150, 152, 153].includes(Number(d.info))) {
          refused.current?.();
          return;
        }
        const t = (d.info as { currentTime?: number } | undefined)?.currentTime;
        if (typeof t === "number") { videoAt.current = t; setAt(t); }
      } catch { /* not the player */ }
    };
    window.addEventListener("message", onMsg);
    const post = (o: unknown) => frame.current?.contentWindow?.postMessage(JSON.stringify(o), "*");
    const hello = setInterval(() => post({ event: "listening", id: 1, channel: "widget" }), 1500);
    seekRef.current = (t: number) => { post({ event: "command", func: "seekTo", args: [t, true] }); post({ event: "command", func: "playVideo", args: [] }); };
    return () => { window.removeEventListener("message", onMsg); clearInterval(hello); seekRef.current = null; videoAt.current = null; };
  }, [video.youtube, videoAt, seekRef]);

  const current = (() => { let i = -1; video.transcript.forEach((c, j) => { if (c.t <= at + 0.5) i = j; }); return i; })();
  useEffect(() => {
    if (!follow || current < 0) return;
    const el = list.current?.children[current] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [current, follow]);

  const seek = (t: number) => seekRef.current?.(t);
  return (
    <div className="flex min-h-full flex-col">
      {windowed ? (
        <WindowSlot {...windowed} />
      ) : video.youtube ? (
        <div className="sticky top-0 z-[5] bg-black">
          <iframe ref={frame} title={video.title} className="aspect-video w-full border-0"
            src={`https://www.youtube-nocookie.com/embed/${video.youtube}?enablejsapi=1&rel=0&modestbranding=1${autoplay ? "&autoplay=1" : ""}&origin=${encodeURIComponent(typeof window === "undefined" ? "" : window.location.origin)}`}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
        </div>
      ) : (
        <a href={video.url} target="_blank" rel="noreferrer" className="m-4 flex items-center gap-2 rounded-lg border border-[hsl(var(--border-default))] p-3 text-xs hover:bg-[hsl(var(--border-default))]/40">
          <Film className="h-4 w-4" /> Play it in a new window; the transcript is below.
        </a>
      )}
      <div className="px-5 py-4">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">
          {video.channel ?? "Video"}{video.duration ? ` · ${clock(video.duration)}` : ""}{video.youtube && !windowed ? ` · at ${clock(at)}` : ""}
        </p>
        <h1 className="mt-1 text-lg font-semibold leading-snug tracking-tight text-[hsl(var(--fg-primary))]">{video.title}</h1>
        {video.chapters.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {video.chapters.map((c, i) => {
              const on = at >= c.start && (video.chapters[i + 1]?.start ?? Infinity) > at;
              return (
                <button key={c.start} type="button" onClick={() => seek(c.start)} disabled={!video.youtube}
                  className={`dense rounded-full border px-2 py-0.5 text-[11px] ${on ? "border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--fg-primary))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--accent-base)/0.4)]"}`}>
                  <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">{clock(c.start)}</span> {c.title}
                </button>
              );
            })}
          </div>
        )}
        <div className="mt-4 flex items-center gap-2">
          <p className="flex-1 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">Transcript</p>
          {video.youtube && video.transcript.length > 0 && (
            <label className="flex items-center gap-1.5 text-[11px] text-[hsl(var(--fg-dim))]">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow along
            </label>
          )}
        </div>
        {pending && <p className="mt-2 flex items-center gap-1.5 text-xs text-[hsl(var(--fg-dim))]">{/^Getting/.test(pending) && <Loader2 className="h-3 w-3 animate-spin" />}{pending}</p>}
        {!pending && video.transcript.length === 0 && <p className="mt-2 text-xs text-[hsl(var(--fg-dim))]">This video has no captions, so there&apos;s no transcript. You can still ask about it and use screen watching.</p>}
        <ol ref={list} className="mt-2 space-y-0.5 text-sm leading-relaxed">
          {video.transcript.map((c, i) => (
            <li key={i} className={`flex gap-2.5 rounded-md px-1.5 py-0.5 ${i === current ? "bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))]"}`}>
              <button type="button" onClick={() => seek(c.t)} disabled={!video.youtube} className="dense w-11 shrink-0 text-right font-mono text-[11px] text-[hsl(var(--accent-base))] hover:underline disabled:text-[hsl(var(--fg-dim))]">{clock(c.t)}</button>
              <span>{c.text}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

// ---- Learn bar (top of the conversation) --------------------------------------

export function LearnBar({ learning, watch, agent, running, onPrompt, onOpen, onExit }: {
  learning: Learning;
  watch: Watch;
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

      <WatchControls watch={watch} agent={agent} canVideo={!!p?.video?.youtube && p.video.transcript.length > 0} />

      <div className="dense mt-2 flex flex-wrap gap-1.5">
        {(p?.video ? VIDEO_PROMPTS : LEARN_PROMPTS).map((q) => (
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

// ---- Watching along: controls and the live thoughts feed ---------------------

function WatchControls({ watch, agent, canVideo }: { watch: Watch; agent: string; canVideo: boolean }) {
  const btn = "dense flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] hover:bg-[hsl(var(--border-default))]/40";
  if (!watch.mode) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-[hsl(var(--fg-dim))]">Watch along:</span>
        {canVideo && (
          <button type="button" onClick={watch.startVideo} className={`${btn} border border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))]`}
            title={`${agent} follows the video's transcript as you watch and shares thoughts. No screenshots.`}>
            <Film className="h-3.5 w-3.5" /> This video
          </button>
        )}
        <button type="button" onClick={() => void watch.startScreen()} className={`${btn} border border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))]`}
          title={`Share a screen, window or tab. ${agent} looks at it every so often and shares thoughts. Stop any time.`}>
          <MonitorUp className="h-3.5 w-3.5" /> Share my screen
        </button>
        {watch.error && <span className="text-[hsl(var(--status-err))]">{watch.error}</span>}
      </div>
    );
  }
  const what = watch.mode === "screen" ? "your screen" : "along";
  return (
    <div role="status" className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-500/10 px-2 py-1 text-[11px]">
      <span className={`h-2 w-2 shrink-0 rounded-full bg-red-500 ${watch.paused ? "" : "animate-pulse"}`} />
      <Eye className="h-3.5 w-3.5 text-red-300" />
      <span className="font-medium text-[hsl(var(--fg-primary))]">{watch.paused ? `Paused watching ${what}` : `${agent} is watching ${what}`}</span>
      {watch.thinking && <Loader2 className="h-3 w-3 animate-spin text-[hsl(var(--fg-dim))]" />}
      <span className="flex-1" />
      <label className="flex items-center gap-1 text-[hsl(var(--fg-dim))]">
        every
        <select value={watch.pace} onChange={(e) => watch.setPace(Number(e.target.value))} aria-label="How often"
          className="rounded border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-1 py-0.5 text-[11px] text-[hsl(var(--fg-primary))]">
          {PACES.map((p) => <option key={p} value={p}>{p < 60 ? `${p}s` : `${p / 60} min`}</option>)}
        </select>
      </label>
      <button type="button" onClick={() => watch.setAloud(!watch.aloud)} aria-pressed={watch.aloud} className={btn}
        title={watch.aloud ? "Thoughts are spoken. Click to only show them." : "Thoughts are only shown. Click to hear them."}>
        {watch.aloud ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
      </button>
      <button type="button" onClick={watch.now} disabled={watch.thinking} className={btn} title="Share a thought now"><Sparkles className="h-3.5 w-3.5" /> Now</button>
      <button type="button" onClick={() => watch.setPaused(!watch.paused)} className={btn}>
        {watch.paused ? <><Play className="h-3.5 w-3.5" /> Resume</> : <><Pause className="h-3.5 w-3.5" /> Pause</>}
      </button>
      <button type="button" onClick={watch.stop} className={`${btn} text-red-300`}><Square className="h-3 w-3 fill-current" /> Stop</button>
    </div>
  );
}

/** The thoughts shared while watching, newest first, above the message box. */
export function LiveThoughts({ watch, agent, onAsk, onSeek }: { watch: Watch; agent: string; onAsk: (text: string) => void; onSeek: (t: number) => void }) {
  const [open, setOpen] = useState(true);
  if (!watch.mode && watch.thoughts.length === 0) return null;
  const list = [...watch.thoughts].reverse();
  return (
    <div className="mx-auto mb-2 max-w-3xl rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] text-xs shadow-lg">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex flex-1 items-center gap-2 text-left">
          <Sparkles className="h-3.5 w-3.5 text-[hsl(var(--accent-base))]" />
          <span className="font-medium text-[hsl(var(--fg-primary))]">Live thoughts</span>
          <span className="text-[hsl(var(--fg-dim))]">
            {watch.thinking ? `${agent} is thinking…` : list.length ? `${list.length}` : watch.mode === "video" ? "Play the video; thoughts come as it goes" : "First thought in a moment"}
          </span>
        </button>
        {watch.mode === "screen" && watch.lastFrame && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={watch.lastFrame} alt={`What ${agent} saw last`} title={`What ${agent} saw last. Screenshots are deleted once looked at.`} className="h-7 rounded border border-[hsl(var(--border-default))]" />
        )}
        {list.length > 0 && <button type="button" onClick={watch.clear} className="dense rounded px-1 text-[10px] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">Clear</button>}
      </div>
      {open && list.length > 0 && (
        <ul className="max-h-40 space-y-1 overflow-y-auto border-t border-[hsl(var(--border-default))] px-3 py-2">
          {list.map((t) => (
            <li key={t.at} className="group flex items-start gap-2">
              <span className="mt-0.5 w-10 shrink-0 font-mono text-[10px] text-[hsl(var(--fg-dim))]">
                {t.videoAt !== undefined
                  ? <button type="button" onClick={() => onSeek(t.videoAt!)} className="text-[hsl(var(--accent-base))] hover:underline">{clock(t.videoAt)}</button>
                  : new Date(t.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
              </span>
              <span className="min-w-0 flex-1 text-[hsl(var(--fg-secondary))]">{t.text}</span>
              <button type="button" onClick={() => onAsk(t.text)} className="dense shrink-0 rounded px-1 text-[10px] text-[hsl(var(--fg-dim))] opacity-0 hover:text-[hsl(var(--fg-primary))] group-hover:opacity-100">Ask more</button>
            </li>
          ))}
        </ul>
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
