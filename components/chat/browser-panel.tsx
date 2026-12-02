"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isVideoUrl, youtubeId } from "./use-learning";
import { Bot, BookOpen, ExternalLink, Globe, Loader2, Maximize2, Monitor, MonitorPlay, Plus, RotateCw, ShieldAlert, Smartphone, Tablet, X } from "lucide-react";

/**
 * Browser panel beside the chat: tabs of pages you or the assistant opened.
 *
 * Pages load in a frame. Before loading, the panel asks /api/chat/frame
 * whether the site allows being framed; most big sites don't, and a blocked
 * frame is just blank, so those tabs show an "open in a new window" card.
 * Local dev servers and your own builds load right in the panel, at the panel's
 * width or at desktop, tablet and phone sizes.
 */

export type BrowserTab = {
  id: number;
  url: string;
  /** Who opened it: the assistant (from a tool step) or you. */
  by: "agent" | "you";
  nonce: number;
  embeddable: boolean | null; // null = checking
  reason?: string;
};

const DEVICES = {
  fit: { label: "Fit panel", w: 0, h: 0, Icon: Maximize2 },
  desktop: { label: "Desktop", w: 1440, h: 900, Icon: Monitor },
  tablet: { label: "Tablet", w: 834, h: 1112, Icon: Tablet },
  phone: { label: "Phone", w: 390, h: 844, Icon: Smartphone },
} as const;
type Device = keyof typeof DEVICES;

export function normalizeUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (/^\d{2,5}$/.test(s)) s = `localhost:${s}`;
  // Words, not an address: look the topic up (Wikipedia jumps straight to the article on a match).
  else if (!/^https?:\/\//i.test(s) && (/\s/.test(s) || !/[.:]/.test(s)) && !/^localhost\b/i.test(s)) {
    return `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(s)}`;
  }
  if (!/^https?:\/\//i.test(s)) s = `${/^(localhost|127\.|\[::1\])/.test(s) ? "http" : "https"}://${s}`;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

let nextId = 1;

/** Tab state for the panel; lives in the Chat page so replies and tool steps can open tabs. */
export function useBrowser(token: string) {
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  // Mirror of tabs for callbacks that fire several times before React re-renders.
  const tabsRef = useRef<BrowserTab[]>([]);
  const commit = useCallback((next: BrowserTab[]) => { tabsRef.current = next; setTabs(next); }, []);

  const check = useCallback(async (id: number, url: string) => {
    let embeddable = true;
    let reason: string | undefined;
    try {
      const r = await fetch(`/api/chat/frame?url=${encodeURIComponent(url)}`, { headers: { authorization: `Bearer ${token}` } });
      const d = (await r.json()) as { embeddable?: boolean; reason?: string };
      embeddable = d.embeddable !== false;
      reason = d.reason;
    } catch { /* let the frame try */ }
    tabsRef.current = tabsRef.current.map((t) => (t.id === id && t.url === url ? { ...t, embeddable, reason } : t));
    setTabs(tabsRef.current);
  }, [token]);

  /** Open a URL: focus the tab that already has it, or add a new tab. */
  const openUrl = useCallback((raw: string, by: "agent" | "you" = "you", reveal = true) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    const hit = tabsRef.current.find((t) => t.url === url);
    if (hit) setActive(hit.id);
    else {
      const id = nextId++;
      commit([...tabsRef.current, { id, url, by, nonce: 0, embeddable: null } satisfies BrowserTab].slice(-12));
      setActive(id);
      void check(id, url);
    }
    if (reveal) setOpen(true);
  }, [check, commit]);

  const navigate = useCallback((id: number, raw: string) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    commit(tabsRef.current.map((t) => (t.id === id ? { ...t, url, nonce: t.nonce + 1, embeddable: null, reason: undefined } : t)));
    void check(id, url);
  }, [check, commit]);

  const reload = useCallback((id: number) => commit(tabsRef.current.map((t) => (t.id === id ? { ...t, nonce: t.nonce + 1 } : t))), [commit]);

  const close = useCallback((id: number) => {
    const ts = tabsRef.current;
    const i = ts.findIndex((t) => t.id === id);
    const rest = ts.filter((t) => t.id !== id);
    commit(rest);
    setActive((cur) => (cur === id ? (rest[Math.max(0, i - 1)]?.id ?? null) : cur));
  }, [commit]);

  // The assistant's own browser, shown live as a pinned first tab.
  const [screen, setScreen] = useState(false);
  const showScreen = useCallback((reveal = true) => {
    setScreen(true);
    setActive(SCREEN);
    if (reveal) setOpen(true);
  }, []);
  const hideScreen = useCallback(() => {
    setScreen(false);
    setActive((cur) => (cur === SCREEN ? (tabsRef.current[tabsRef.current.length - 1]?.id ?? null) : cur));
  }, []);

  return { token, tabs, active, setActive, open, setOpen, openUrl, navigate, reload, close, screen, showScreen, hideScreen };
}

/** The active-tab id of the assistant's screen tab. */
export const SCREEN = -1;

export type Browser = ReturnType<typeof useBrowser>;

/** What the Learning Station adds to the panel: the Reader view and its hooks. */
export type PanelLearn = {
  reader: boolean;
  setReader: (on: boolean) => void;
  /** Renders the Reader view for the active tab. */
  renderReader: (tab: BrowserTab) => React.ReactNode;
};

export function BrowserPanel({ b, learn, agent = "Celeste", onAgentOpen }: {
  b: Browser;
  learn?: PanelLearn;
  agent?: string;
  /** Ask the assistant to open a page in its own browser (shown live in the screen tab). */
  onAgentOpen?: (url: string) => void;
}) {
  const onScreen = b.screen && b.active === SCREEN;
  const tab = onScreen ? null : (b.tabs.find((t) => t.id === b.active) ?? null);
  const [address, setAddress] = useState("");
  const [device, setDevice] = useState<Device>("fit");
  const [scale, setScale] = useState(1);
  const stage = useRef<HTMLDivElement | null>(null);

  const [agentUrl, setAgentUrl] = useState("");
  useEffect(() => { setAddress(onScreen ? agentUrl : (tab?.url ?? "")); }, [tab?.url, tab?.id, onScreen, agentUrl]);

  useEffect(() => {
    const el = stage.current;
    if (!el || device === "fit") { setScale(1); return; }
    const d = DEVICES[device];
    const fit = () => setScale(Math.min(1, (el.clientWidth - 24) / d.w, (el.clientHeight - 24) / d.h));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [device, b.open]);

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    if (onScreen) {
      const url = normalizeUrl(address);
      if (url && url !== agentUrl && onAgentOpen) onAgentOpen(url);
      else if (url) b.openUrl(url, "you");
    } else if (tab) b.navigate(tab.id, address);
    else b.openUrl(address, "you");
  };

  const d = DEVICES[device];
  return (
    <section aria-label="Browser panel" className="flex h-full min-h-0 flex-col bg-[hsl(var(--background))]">
      {/* Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[hsl(var(--border-default))] px-2 pt-2">
        {b.screen ? (
          <div className={`group flex shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 py-1 text-xs ${onScreen ? "border-[hsl(var(--border-default))] bg-[hsl(var(--border-default))]/30" : "border-transparent text-[hsl(var(--fg-dim))]"}`}>
            <button type="button" onClick={() => b.showScreen()} title={`${agent}'s own browser, live`} className="flex items-center gap-1.5">
              <MonitorPlay className="h-3 w-3 shrink-0 text-cyan-400" />
              <span>{agent}&apos;s screen</span>
            </button>
            <button type="button" onClick={b.hideScreen} aria-label={`Close ${agent}'s screen`} className="rounded p-0.5 opacity-60 hover:bg-[hsl(var(--border-default))]/60 hover:opacity-100"><X className="h-3 w-3" /></button>
          </div>
        ) : (
          <button type="button" onClick={() => b.showScreen()} title={`Watch ${agent}'s own browser live`} aria-label={`Show ${agent}'s screen`}
            className="mb-1 flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
            <MonitorPlay className="h-3.5 w-3.5" /> {agent}&apos;s screen
          </button>
        )}
        {b.tabs.map((t) => {
          const host = (() => { try { return new URL(t.url).host; } catch { return t.url; } })();
          const on = t.id === b.active;
          return (
            <div key={t.id} className={`group flex max-w-[180px] shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 py-1 text-xs ${on ? "border-[hsl(var(--border-default))] bg-[hsl(var(--border-default))]/30" : "border-transparent text-[hsl(var(--fg-dim))]"}`}>
              <button type="button" onClick={() => b.setActive(t.id)} title={`${t.url}${t.by === "agent" ? "\nOpened by the assistant" : ""}`} className="flex min-w-0 items-center gap-1.5">
                {t.by === "agent" ? <Bot className="h-3 w-3 shrink-0 text-cyan-400" /> : <Globe className="h-3 w-3 shrink-0" />}
                <span className="truncate">{host}</span>
              </button>
              <button type="button" onClick={() => b.close(t.id)} aria-label={`Close ${host}`} className="rounded p-0.5 opacity-60 hover:bg-[hsl(var(--border-default))]/60 hover:opacity-100"><X className="h-3 w-3" /></button>
            </div>
          );
        })}
        <button type="button" onClick={() => { b.setActive(null); setAddress(""); }} title="New tab" aria-label="New tab"
          className="mb-1 rounded p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><Plus className="h-3.5 w-3.5" /></button>
        <span className="flex-1" />
        <button type="button" onClick={() => b.setOpen(false)} title="Hide browser panel" aria-label="Hide browser panel"
          className="mb-1 rounded p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><X className="h-3.5 w-3.5" /></button>
      </div>

      {/* Address bar + sizes */}
      <div className="flex items-center gap-1.5 border-b border-[hsl(var(--border-default))] px-2 py-1.5">
        <form onSubmit={go} className="flex min-w-0 flex-1 items-center rounded-md border border-[hsl(var(--border-default))] px-2 py-1">
          <input value={address} onChange={(e) => setAddress(e.target.value)}
            placeholder={onScreen ? `Send ${agent} to an address or topic` : learn ? "Address, or a topic to look up" : "Address, a topic, or a port like 3000"}
            title={onScreen ? `Press Enter to send ${agent} there` : undefined}
            aria-label="Address" className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none" />
        </form>
        {tab && (
          <>
            <button type="button" onClick={() => b.reload(tab.id)} title="Reload" aria-label="Reload" className="rounded p-1.5 hover:bg-[hsl(var(--border-default))]/40"><RotateCw className="h-3.5 w-3.5" /></button>
            <a href={tab.url} target="_blank" rel="noreferrer" title="Open in a new window" aria-label="Open in a new window" className="rounded p-1.5 hover:bg-[hsl(var(--border-default))]/40"><ExternalLink className="h-3.5 w-3.5" /></a>
          </>
        )}
        {learn && (
          <div className="flex rounded-md border border-[hsl(var(--border-default))] p-0.5 text-[11px]" role="group" aria-label="View">
            <button type="button" onClick={() => learn.setReader(true)} aria-pressed={learn.reader} title="Reader: the page's text, where you can highlight and ask about any part"
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${learn.reader ? "bg-[hsl(var(--border-default))]/60" : "text-[hsl(var(--fg-dim))]"}`}>
              <BookOpen className="h-3.5 w-3.5" /> Reader
            </button>
            <button type="button" onClick={() => learn.setReader(false)} aria-pressed={!learn.reader} title="Live page: the site as it looks"
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${!learn.reader ? "bg-[hsl(var(--border-default))]/60" : "text-[hsl(var(--fg-dim))]"}`}>
              <Globe className="h-3.5 w-3.5" /> Live
            </button>
          </div>
        )}
        {!(learn?.reader) && !onScreen && <div className="flex rounded-md border border-[hsl(var(--border-default))] p-0.5">
          {(Object.keys(DEVICES) as Device[]).map((key) => {
            const { label, Icon } = DEVICES[key];
            return (
              <button key={key} type="button" onClick={() => setDevice(key)} title={label} aria-label={label} aria-pressed={device === key}
                className={`rounded p-1 ${device === key ? "bg-[hsl(var(--border-default))]/60" : "text-[hsl(var(--fg-dim))]"}`}>
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
        </div>}
      </div>

      {/* Page */}
      <div ref={stage} className="relative flex min-h-0 flex-1 items-start justify-center overflow-hidden bg-black/20">
        {onScreen ? (
          <AgentScreen token={b.token} agent={agent} onUrl={setAgentUrl} onOpenHere={(u) => b.openUrl(u, "you")} />
        ) : !tab ? (
          <div className="m-auto max-w-xs p-6 text-center text-xs text-[hsl(var(--fg-dim))]">
            {learn ? <BookOpen className="mx-auto mb-2 h-6 w-6 opacity-60" /> : <Globe className="mx-auto mb-2 h-6 w-6 opacity-60" />}
            {learn
              ? "Type a topic or an address above, or ask in the chat where to start. Pages open here, and the assistant reads along with you."
              : "Pages the assistant visits open here as tabs. Click any link in the chat, or type an address above."}
          </div>
        ) : learn && (learn.reader || tab.embeddable === false || isVideoUrl(tab.url)) ? (
          learn.renderReader(tab)
        ) : youtubeId(tab.url) ? (
          // YouTube won't load in a frame, but its embed player does: play it right here, with sound.
          <iframe key={`${tab.id}-${tab.nonce}-${tab.url}`} title={tab.url} className="aspect-video w-full max-h-full border-0 bg-black"
            src={`https://www.youtube-nocookie.com/embed/${youtubeId(tab.url)}?autoplay=1&rel=0`}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
        ) : tab.embeddable === null ? (
          <p className="m-auto text-xs text-[hsl(var(--fg-dim))]">Checking {tab.url}…</p>
        ) : tab.embeddable === false ? (
          <div className="m-auto max-w-sm rounded-lg border border-[hsl(var(--border-default))] p-5 text-center text-sm">
            <ShieldAlert className="mx-auto mb-2 h-6 w-6 text-amber-400" />
            <p className="mb-1 font-medium">Can&apos;t show this page here</p>
            <p className="mb-4 text-xs text-[hsl(var(--fg-dim))]">{tab.reason ?? "This site blocks being shown inside another page."}</p>
            <div className="flex flex-wrap justify-center gap-2">
              {onAgentOpen && (
                <button type="button" onClick={() => onAgentOpen(tab.url)} title={`${agent} opens it in ${agent}'s own browser, and you watch it live here`}
                  className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-500/25">
                  <MonitorPlay className="h-3.5 w-3.5" /> Have {agent} open it
                </button>
              )}
              <a href={tab.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-3 py-1.5 text-xs hover:bg-[hsl(var(--border-default))]/40">
                <ExternalLink className="h-3.5 w-3.5" /> Open in a new window
              </a>
            </div>
            <p className="mt-3 break-all font-mono text-[10px] text-[hsl(var(--fg-dim))]">{tab.url}</p>
          </div>
        ) : device === "fit" ? (
          <iframe key={`${tab.id}-${tab.nonce}-${tab.url}`} src={tab.url} title={tab.url} className="h-full w-full border-0 bg-white"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
        ) : (
          <div className="p-3" style={{ width: d.w * scale + 24 }}>
            <div style={{ width: d.w * scale, height: d.h * scale }}>
              <div style={{ width: d.w, height: d.h, transform: `scale(${scale})`, transformOrigin: "top left" }}
                className={`overflow-hidden bg-white shadow-2xl ${device === "desktop" ? "rounded-md" : "rounded-[28px] ring-8 ring-neutral-800"}`}>
                <iframe key={`${tab.id}-${tab.nonce}-${tab.url}`} src={tab.url} title={tab.url} className="h-full w-full border-0"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
              </div>
            </div>
            <p className="mt-1.5 text-center font-mono text-[10px] text-[hsl(var(--fg-dim))]">{d.w}×{d.h}{scale < 1 ? ` at ${Math.round(scale * 100)}%` : ""}</p>
          </div>
        )}
      </div>
    </section>
  );
}

type Frame = { url: string; title: string; image: string; tabs: { url: string; title: string }[]; at: number };
type View = { live: false; reason: string; last?: Frame } | ({ live: true } & Frame);

/**
 * The assistant's own browser, live: a screenshot every second or so while
 * this tab is on screen. Sites that won't load in a frame (YouTube, Google,
 * most big sites) still show here, because it's the assistant's real browser.
 * The browser closes between steps, so the last frame stays up until the next.
 */
function AgentScreen({ token, agent, onUrl, onOpenHere }: {
  token: string;
  agent: string;
  onUrl: (url: string) => void;
  onOpenHere: (url: string) => void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [now, setNow] = useState(Date.now());
  const onUrlRef = useRef(onUrl);
  onUrlRef.current = onUrl;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const visible = document.visibilityState === "visible";
      if (visible) {
        try {
          const r = await fetch("/api/chat/agent-view", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
          const v = (await r.json()) as View;
          if (!alive) return;
          setView(v);
          const f = v.live ? v : v.last;
          if (f) onUrlRef.current(f.url);
        } catch { /* try again */ }
      }
      setNow(Date.now());
      if (alive) timer = setTimeout(tick, visible ? 1200 : 5000);
    };
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [token]);

  if (!view) return <p className="m-auto flex items-center gap-2 text-xs text-[hsl(var(--fg-dim))]"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Looking for {agent}&apos;s browser…</p>;
  const frame = view.live ? view : view.last;
  if (!frame) {
    return (
      <div className="m-auto max-w-xs p-6 text-center text-xs text-[hsl(var(--fg-dim))]">
        <MonitorPlay className="mx-auto mb-2 h-6 w-6 opacity-60" />
        <p className="mb-1 text-sm text-[hsl(var(--fg-primary))]">Nothing on {agent}&apos;s screen yet</p>
        <p>Type an address above, or ask in the chat, and you&apos;ll watch {agent} browse here.</p>
      </div>
    );
  }
  const age = Math.max(0, Math.round((now - frame.at) / 1000));
  const ago = age < 60 ? `${age}s ago` : age < 3600 ? `${Math.round(age / 60)} min ago` : "a while ago";
  return (
    <div className="flex h-full w-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-2 py-1 text-[11px]">
        {view.live
          ? <span className="flex shrink-0 items-center gap-1 text-red-400"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-400" />Live</span>
          : <span className="shrink-0 text-[hsl(var(--fg-dim))]" title="The browser closes between steps; this is the last thing it showed.">Last seen {ago}</span>}
        <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-secondary,var(--fg-primary)))]" title={frame.url}>{frame.title || frame.url}</span>
        {frame.tabs.length > 1 && <span className="shrink-0 text-[hsl(var(--fg-dim))]">{frame.tabs.length} tabs</span>}
        <button type="button" onClick={() => onOpenHere(frame.url)} title="Open this page in a tab of your own"
          className="shrink-0 rounded px-1.5 py-0.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">Open it yourself</button>
      </div>
      <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto p-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={frame.image} alt={`${agent}'s browser showing ${frame.title || frame.url}`}
          className={`max-h-full max-w-full rounded-md object-contain shadow-2xl transition-opacity ${view.live ? "" : "opacity-80"}`} />
      </div>
    </div>
  );
}