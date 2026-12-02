"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isVideoUrl } from "./use-learning";
import { Bot, BookOpen, ExternalLink, Globe, Maximize2, Monitor, Plus, RotateCw, ShieldAlert, Smartphone, Tablet, X } from "lucide-react";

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

  return { tabs, active, setActive, open, setOpen, openUrl, navigate, reload, close };
}

export type Browser = ReturnType<typeof useBrowser>;

/** What the Learning Station adds to the panel: the Reader view and its hooks. */
export type PanelLearn = {
  reader: boolean;
  setReader: (on: boolean) => void;
  /** Renders the Reader view for the active tab. */
  renderReader: (tab: BrowserTab) => React.ReactNode;
};

export function BrowserPanel({ b, learn }: { b: Browser; learn?: PanelLearn }) {
  const tab = b.tabs.find((t) => t.id === b.active) ?? null;
  const [address, setAddress] = useState("");
  const [device, setDevice] = useState<Device>("fit");
  const [scale, setScale] = useState(1);
  const stage = useRef<HTMLDivElement | null>(null);

  useEffect(() => { setAddress(tab?.url ?? ""); }, [tab?.url, tab?.id]);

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
    if (tab) b.navigate(tab.id, address);
    else b.openUrl(address, "you");
  };

  const d = DEVICES[device];
  return (
    <section aria-label="Browser panel" className="flex h-full min-h-0 flex-col bg-[hsl(var(--background))]">
      {/* Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[hsl(var(--border-default))] px-2 pt-2">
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
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={learn ? "Address, or a topic to look up" : "Address, a topic, or a port like 3000"}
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
        {!(learn?.reader) && <div className="flex rounded-md border border-[hsl(var(--border-default))] p-0.5">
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
        {!tab ? (
          <div className="m-auto max-w-xs p-6 text-center text-xs text-[hsl(var(--fg-dim))]">
            {learn ? <BookOpen className="mx-auto mb-2 h-6 w-6 opacity-60" /> : <Globe className="mx-auto mb-2 h-6 w-6 opacity-60" />}
            {learn
              ? "Type a topic or an address above, or ask in the chat where to start. Pages open here, and the assistant reads along with you."
              : "Pages the assistant visits open here as tabs. Click any link in the chat, or type an address above."}
          </div>
        ) : learn && (learn.reader || tab.embeddable === false || isVideoUrl(tab.url)) ? (
          learn.renderReader(tab)
        ) : tab.embeddable === null ? (
          <p className="m-auto text-xs text-[hsl(var(--fg-dim))]">Checking {tab.url}…</p>
        ) : tab.embeddable === false ? (
          <div className="m-auto max-w-sm rounded-lg border border-[hsl(var(--border-default))] p-5 text-center text-sm">
            <ShieldAlert className="mx-auto mb-2 h-6 w-6 text-amber-400" />
            <p className="mb-1 font-medium">Can&apos;t show this page here</p>
            <p className="mb-4 text-xs text-[hsl(var(--fg-dim))]">{tab.reason ?? "This site blocks being shown inside another page."}</p>
            <a href={tab.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-500/25">
              <ExternalLink className="h-3.5 w-3.5" /> Open in a new window
            </a>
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
