"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isVideoUrl, youtubeId } from "./use-learning";
import { bare, forget, hostOf, remember, suggest, type Visit } from "./browser-history";
import { searchUrl } from "@/lib/search-engine";
import { AppWindow, Bot, BookOpen, Sparkles, Clock, ExternalLink, Eye, EyeOff, Globe, Loader2, Lock, LockOpen, Maximize2, Monitor, MonitorPlay, Plus, RotateCw, ShieldAlert, Smartphone, Tablet, X } from "lucide-react";

/**
 * Browser panel beside the chat: tabs of pages you or the assistant opened.
 *
 * Pages load in a frame. Before loading, the panel asks /api/chat/frame
 * whether the site allows being framed; most big sites don't, and a blocked
 * frame is just blank, so those pages open in a real browser window laid
 * over the panel instead. The address bar suggests sites you've been to.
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
  /** The page is open in its own browser window, because the site won't load in a frame. */
  popped?: boolean | "opening";
  /** YouTube refused to play this video in the panel's player (music videos often do). */
  noEmbed?: boolean;
  /** The page's name, when known (kept with the saved tabs). */
  title?: string;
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
  // Words, not an address: search on the engine picked in Settings (Bing, Edge's own, by default).
  else if (!/^https?:\/\//i.test(s) && (/\s/.test(s) || !/[.:]/.test(s)) && !/^localhost\b/i.test(s)) {
    return searchUrl(s);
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

// YouTube videos that refused the embed player (music videos often do), remembered so going
// back to one opens its real window straight away instead of flashing "This video is unavailable".
const REFUSED_KEY = "darkhorses.youtube.refused";
function refusedIds(): string[] {
  try { return JSON.parse(localStorage.getItem(REFUSED_KEY) ?? "[]") as string[]; } catch { return []; }
}
export function videoRefused(url: string): boolean {
  const id = youtubeId(url);
  return !!id && refusedIds().includes(id);
}
function rememberRefused(url: string) {
  const id = youtubeId(url);
  if (!id) return;
  try { localStorage.setItem(REFUSED_KEY, JSON.stringify([...refusedIds().filter((x) => x !== id), id].slice(-200))); } catch { /* no storage */ }
}

// The open tabs, kept in this browser's localStorage so they come back after a reload or a
// restart of the app. One set for the whole Chat page (the panel isn't per chat). Only the
// pages are kept: real windows and frame checks start fresh, and nothing pops out on restore.
const TABS_KEY = "darkhorses.browser.tabs";
/** Whether chat messages carry a screenshot of the panel ("0" = off). */
const SHARE_KEY = "darkhorses.browser.share";
type SavedTabs = { tabs: { url: string; title?: string; by: "agent" | "you" }[]; active: number; open: boolean };
function readSavedTabs(): SavedTabs | null {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) ?? "null") as SavedTabs | null;
    if (!v || !Array.isArray(v.tabs)) return null;
    const tabs = v.tabs.filter((t) => t && typeof t.url === "string" && normalizeUrl(t.url) === t.url).slice(-12);
    return { tabs, active: typeof v.active === "number" ? v.active : -1, open: v.open === true };
  } catch { return null; }
}

/** Tab state for the panel; lives in the Chat page so replies and tool steps can open tabs. */
export function useBrowser(token: string) {
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  // Mirror of tabs for callbacks that fire several times before React re-renders.
  const tabsRef = useRef<BrowserTab[]>([]);
  const commit = useCallback((next: BrowserTab[]) => { tabsRef.current = next; setTabs(next); }, []);

  // Pages that won't load in a frame open in a real browser window laid over the panel.
  // The panel tells the hook where its page area is on screen, and whether to pop pages out
  // (the Learning Station shows its Reader for those instead).
  const placeRef = useRef<(() => DOMRect | null) | null>(null);
  // A video YouTube won't play in the panel: its real window sits over the player's spot only,
  // so the transcript below stays in view. The Learning Station's video view sets this.
  const slotRef = useRef<(() => DOMRect | null) | null>(null);
  const autoPopRef = useRef(true);
  // Real windows by tab: an Edge window the server opened (its handle), or, where the
  // server can't, a pop-up this page opened itself.
  const windows = useRef(new Map<number, number | Window>());
  // Which of those windows are over the panel right now (shown) or parked behind the app.
  const shown = useRef(new Map<number, boolean>());

  const setPopped = useCallback((id: number, popped: boolean | "opening") => {
    tabsRef.current = tabsRef.current.map((t) => (t.id === id ? { ...t, popped } : t));
    setTabs(tabsRef.current);
  }, []);

  const win = useCallback(async (body: Record<string, unknown>) => {
    try {
      const r = await fetch("/api/browser/window", {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      return (await r.json()) as { ok?: boolean; hwnd?: number };
    } catch { return {}; }
  }, [token]);

  /** Where the panel's page area is on screen, in real pixels. */
  const panelRect = useCallback(() => {
    const slot = slotRef.current?.() ?? null;
    const r = slot ?? placeRef.current?.();
    const dpr = window.devicePixelRatio || 1;
    const chromeX = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
    const chromeY = Math.max(0, window.outerHeight - window.innerHeight - chromeX);
    return {
      x: (window.screenX + chromeX + (r?.left ?? 80)) * dpr,
      y: (window.screenY + chromeY + (r?.top ?? 80)) * dpr,
      w: Math.max(slot ? 320 : 480, r?.width ?? 1000) * dpr,
      h: Math.max(slot ? 240 : 420, r?.height ?? 760) * dpr,
    };
  }, []);

  // Lock: the page window stays locked onto the panel. When the app window moves or resizes,
  // the panel is resized, or you drag or maximize the page window itself, it snaps back over
  // the panel. On by default; the lock button beside the address bar turns it off (remembered).
  const [locked, setLockedState] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem("darkhorses.browser.lock") === "0") setLockedState(false); } catch { /* no storage */ }
  }, []);
  const setLocked = useCallback((on: boolean) => {
    setLockedState(on);
    try { localStorage.setItem("darkhorses.browser.lock", on ? "1" : "0"); } catch { /* no storage */ }
  }, []);
  // The last spot each window was fitted to, and when, so moves are cheap and a dragged
  // window still snaps back within a couple of seconds.
  const fitted = useRef(new Map<number, { key: string; at: number }>());
  const fitting = useRef(new Set<number>());
  useEffect(() => {
    if (!locked) return;
    const t = setInterval(() => {
      for (const [id, w] of windows.current) {
        if (typeof w !== "number" || !shown.current.get(id) || fitting.current.has(id)) continue;
        const rect = panelRect();
        const key = [rect.x, rect.y, rect.w, rect.h].map(Math.round).join(",");
        const last = fitted.current.get(id);
        if (last && last.key === key && Date.now() - last.at < 2000) continue;
        fitting.current.add(id);
        fitted.current.set(id, { key, at: Date.now() });
        void win({ action: "fit", hwnd: w, rect }).finally(() => fitting.current.delete(id));
      }
    }, 250);
    return () => clearInterval(t);
  }, [locked, win, panelRect]);

  /** Open the tab's page in a real browser window over the panel. */
  const popOut = useCallback(async (id: number, url?: string) => {
    const tab = tabsRef.current.find((t) => t.id === id);
    const target = url ?? tab?.url;
    if (!target) return false;
    const old = windows.current.get(id);
    if (typeof old === "number") void win({ action: "close", hwnd: old });
    setPopped(id, "opening");
    const d = await win({ action: "open", url: target, rect: panelRect() });
    if (d.ok && d.hwnd) {
      windows.current.set(id, d.hwnd);
      shown.current.set(id, true);
      setPopped(id, true);
      return true;
    }
    // No server window (not on Windows, or Edge missing): try a pop-up from the page.
    const r = panelRect();
    const dpr = window.devicePixelRatio || 1;
    let w: Window | null = null;
    try {
      w = window.open(target, "darkhorses-page", `popup=yes,width=${Math.round(r.w / dpr)},height=${Math.round(r.h / dpr)},left=${Math.round(r.x / dpr)},top=${Math.round(r.y / dpr)}`);
    } catch { w = null; }
    if (w) { windows.current.set(id, w); setPopped(id, true); return true; }
    setPopped(id, false);
    return false;
  }, [win, panelRect, setPopped]);

  const closeWindow = useCallback((id: number) => {
    const w = windows.current.get(id);
    windows.current.delete(id);
    if (typeof w === "number") void win({ action: "close", hwnd: w });
    else { try { w?.close(); } catch { /* already gone */ } }
  }, [win]);

  // Notice when you close a real window yourself, so the tab offers to open it again.
  useEffect(() => {
    const t = setInterval(async () => {
      for (const [id, w] of [...windows.current]) {
        const gone = typeof w === "number" ? (await win({ action: "alive", hwnd: w })).ok === false : w.closed;
        if (gone && windows.current.get(id) === w) { windows.current.delete(id); setPopped(id, false); }
      }
    }, 2500);
    return () => clearInterval(t);
  }, [win, setPopped]);

  /** Bring a tab's real window to the front (or open it again if it was closed). */
  const focusWindow = useCallback(async (id: number) => {
    const w = windows.current.get(id);
    if (typeof w === "number") {
      shown.current.set(id, true);
      if ((await win({ action: "focus", hwnd: w })).ok) return true;
    } else if (w && !w.closed) {
      try { w.focus(); return true; } catch { /* reopen below */ }
    }
    return popOut(id);
  }, [win, popOut]);

  // A page in its own window is laid over the panel and owned by the app window (the server
  // does that), so clicking or typing in the chat can't push it behind. Only the page the panel
  // is showing stays over it: when the panel is hidden or shows something else, the window is
  // parked (it drops behind the app again, still open), and shown again when you come back.
  const showOnly = useCallback((id: number | null) => {
    for (const [tid, w] of windows.current) {
      if (typeof w !== "number") continue;
      const want = tid === id;
      if (shown.current.get(tid) === want) continue;
      shown.current.set(tid, want);
      fitted.current.delete(tid); // shown again: lock it back onto the panel right away
      void win({ action: want ? "show" : "park", hwnd: w });
    }
    for (const tid of [...shown.current.keys()]) if (!windows.current.has(tid)) shown.current.delete(tid);
  }, [win]);

  const check = useCallback(async (id: number, url: string, mine: boolean) => {
    let embeddable = true;
    let reason: string | undefined;
    try {
      const r = await fetch(`/api/chat/frame?url=${encodeURIComponent(url)}`, { headers: { authorization: `Bearer ${token}` } });
      const d = (await r.json()) as { embeddable?: boolean; reason?: string };
      embeddable = d.embeddable !== false;
      reason = d.reason;
    } catch { /* let the frame try */ }
    const still = tabsRef.current.some((t) => t.id === id && t.url === url);
    tabsRef.current = tabsRef.current.map((t) => (t.id === id && t.url === url ? { ...t, embeddable, reason } : t));
    setTabs(tabsRef.current);
    // Something you opened yourself goes straight to a real window; pages the assistant
    // opened wait for a click, so they never jump in front of you.
    // A YouTube video plays in the panel's own player, so it only needs a window if that player refuses it.
    if (still && !embeddable && mine && autoPopRef.current && !youtubeId(url)) void popOut(id, url);
  }, [token, popOut]);

  /** Open a URL: focus the tab that already has it, or add a new tab. */
  const openUrl = useCallback((raw: string, by: "agent" | "you" = "you", reveal = true) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    remember(url);
    const hit = tabsRef.current.find((t) => t.url === url);
    if (hit) {
      setActive(hit.id);
      if (windows.current.has(hit.id)) void focusWindow(hit.id);
    } else {
      const id = nextId++;
      const kept = [...tabsRef.current, { id, url, by, nonce: 0, embeddable: null, noEmbed: videoRefused(url) || undefined } satisfies BrowserTab];
      for (const gone of kept.slice(0, -12)) closeWindow(gone.id);
      commit(kept.slice(-12));
      setActive(id);
      void check(id, url, by === "you");
    }
    if (reveal) setOpen(true);
  }, [check, commit, closeWindow, focusWindow]);

  /**
   * The assistant is working the TradingView chart: show TradingView's window over the panel.
   * Unlike other pages it opened, this one pops out straight away (you asked it to drive the
   * chart, so you'll want to watch). An already-open window is left as it is.
   */
  const openTradingView = useCallback((raw = "https://www.tradingview.com/chart/") => {
    const isTv = (u: string) => { try { return /(^|\.)tradingview\.com$/i.test(new URL(u).hostname); } catch { return false; } };
    let hit = tabsRef.current.find((t) => isTv(t.url));
    if (!hit) {
      const id = nextId++;
      hit = { id, url: raw, by: "agent", nonce: 0, embeddable: false, noEmbed: true } satisfies BrowserTab;
      const kept = [...tabsRef.current, hit];
      for (const gone of kept.slice(0, -12)) closeWindow(gone.id);
      commit(kept.slice(-12));
    }
    setActive(hit.id);
    setOpen(true);
    if (!windows.current.has(hit.id)) void popOut(hit.id);
  }, [commit, closeWindow, popOut]);

  const navigate = useCallback((id: number, raw: string) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    remember(url);
    // A new address replaces the tab's real window too: it reopens if the new page needs one.
    closeWindow(id);
    commit(tabsRef.current.map((t) => (t.id === id ? { ...t, url, nonce: t.nonce + 1, embeddable: null, reason: undefined, popped: false, noEmbed: videoRefused(url) } : t)));
    void check(id, url, true);
  }, [check, commit, closeWindow]);

  const markNoEmbed = useCallback((id: number) => {
    tabsRef.current = tabsRef.current.map((t) => (t.id === id ? { ...t, noEmbed: true, embeddable: false } : t));
    setTabs(tabsRef.current);
  }, []);

  /** YouTube refused to play this tab's video in the panel: play it in its real window instead
   *  (the one already open, if there is one), and remember it for next time. */
  const refuseVideo = useCallback((id: number, open = true) => {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab) return;
    rememberRefused(tab.url);
    markNoEmbed(id);
    // The Learning Station's video view opens it itself, right over the player's spot.
    if (open && !windows.current.has(id)) void popOut(id);
  }, [markNoEmbed, popOut]);

  const reload = useCallback((id: number) => commit(tabsRef.current.map((t) => (t.id === id ? { ...t, nonce: t.nonce + 1 } : t))), [commit]);

  // Bring back the tabs from last time, then keep the saved copy current. Restored pages
  // that won't load in a frame wait for a click to open their window (mine = false).
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const saved = readSavedTabs();
    if (saved?.tabs.length && !tabsRef.current.length) {
      const back = saved.tabs.map((t) => ({ id: nextId++, url: t.url, by: t.by === "agent" ? "agent" as const : "you" as const, nonce: 0, embeddable: null, title: t.title, noEmbed: videoRefused(t.url) || undefined } satisfies BrowserTab));
      commit(back);
      setActive(back[saved.active]?.id ?? back[back.length - 1].id);
      if (saved.open) setOpen(true);
      for (const t of back) void check(t.id, t.url, false);
    }
    setRestored(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!restored) return;
    const save: SavedTabs = {
      tabs: tabs.map((t) => ({ url: t.url, by: t.by, ...(t.title ? { title: t.title } : { title: hostOf(t.url) }) })),
      active: tabs.findIndex((t) => t.id === active),
      open,
    };
    try { localStorage.setItem(TABS_KEY, JSON.stringify(save)); } catch { /* not remembered */ }
  }, [restored, tabs, active, open]);

  const close = useCallback((id: number) => {
    closeWindow(id);
    const ts = tabsRef.current;
    const i = ts.findIndex((t) => t.id === id);
    const rest = ts.filter((t) => t.id !== id);
    commit(rest);
    setActive((cur) => (cur === id ? (rest[Math.max(0, i - 1)]?.id ?? null) : cur));
  }, [commit, closeWindow]);

  // Share: each chat message sent while the panel is open and on screen carries ONE screenshot of
  // what the panel shows (your own signed-in view), so the assistant sees what you see. On by
  // default, shown beside the address bar and under the message box; the eye turns it off (remembered).
  const [share, setShareState] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem(SHARE_KEY) === "0") setShareState(false); } catch { /* no storage */ }
  }, []);
  const setShare = useCallback((on: boolean) => {
    setShareState(on);
    try { localStorage.setItem(SHARE_KEY, on ? "1" : "0"); } catch { /* no storage */ }
  }, []);
  const live = useRef({ share, open, active });
  live.current = { share, open, active };

  /**
   * A screenshot of the panel as it looks right now (a ~1280px JPEG data URL), or null when
   * sharing is off, the panel is hidden, this page isn't on screen, or it shows the assistant's
   * own browser. Taken when you send, kept only in memory for that one message.
   */
  const capture = useCallback(async (): Promise<string | null> => {
    const { share: on, open: shownPanel, active: id } = live.current;
    if (!on || !shownPanel || id === null || id === SCREEN || document.visibilityState !== "visible") return null;
    if (!tabsRef.current.some((t) => t.id === id)) return null;
    const w = windows.current.get(id);
    // A pop-up this page opened itself can't be captured; the panel only shows a placeholder for it.
    if (w !== undefined && typeof w !== "number") return null;
    const hwnd = typeof w === "number" && shown.current.get(id) ? w : 0;
    const stage = placeRef.current?.() ?? null;
    if (!hwnd && !stage) return null;
    const dpr = window.devicePixelRatio || 1;
    const chromeX = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
    const chromeY = Math.max(0, window.outerHeight - window.innerHeight - chromeX);
    const rect = hwnd ? panelRect() : {
      x: (window.screenX + chromeX + stage!.left) * dpr, y: (window.screenY + chromeY + stage!.top) * dpr,
      w: stage!.width * dpr, h: stage!.height * dpr,
    };
    const ctl = new AbortController();
    // The first capture after a restart loads the imaging library from disk, which can take a few seconds.
    const timer = setTimeout(() => ctl.abort(), 12_000);
    const win = { x: window.screenX * dpr, y: window.screenY * dpr, w: window.outerWidth * dpr, h: window.outerHeight * dpr };
    try {
      const r = await fetch("/api/browser/window", {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "capture", hwnd, rect, win }), signal: ctl.signal, cache: "no-store",
      });
      const d = (await r.json()) as { ok?: boolean; image?: string };
      return d.ok && d.image?.startsWith("data:image/") ? d.image : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }, [token, panelRect]);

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

  return { token, tabs, active, setActive, open, setOpen, openUrl, openTradingView, navigate, reload, close, screen, showScreen, hideScreen,
    popOut, focusWindow, closeWindow, showOnly, placeRef, slotRef, autoPopRef, markNoEmbed, refuseVideo, locked, setLocked, share, setShare, capture };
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

export function BrowserPanel({ b, learn, agent = "Celeste", onAgentOpen, onAsk }: {
  b: Browser;
  learn?: PanelLearn;
  agent?: string;
  /** Ask the assistant to open a page in its own browser (shown live in the screen tab). */
  onAgentOpen?: (url: string) => void;
  /** Ask mode: a question typed in the address bar goes to the assistant (answer with sources, in the chat). */
  onAsk?: (question: string) => void;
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

  // Which tab's real window belongs over the panel right now: the active tab, when the panel
  // shows its "open in its own window" view. Hiding the panel (unmount) parks them all.
  // A YouTube video that refused the panel's player plays in its window, in the Learning Station too.
  const refusedVideo = !!tab && !!youtubeId(tab.url) && !!tab.noEmbed;
  const overPanel = b.open && !onScreen && tab && tab.popped === true && tab.embeddable !== null
    && (refusedVideo || (!(learn && (learn.reader || isVideoUrl(tab.url))) && !youtubeId(tab.url))) ? tab.id : null;
  const showOnly = b.showOnly;
  useEffect(() => { showOnly(overPanel); }, [showOnly, overPanel]);
  useEffect(() => () => showOnly(null), [showOnly]);

  // Learning Station, Live view: a page that won't load in the panel opens in its real window
  // right away, laid over the panel (Reader parks it behind the app again). Once per page, so
  // closing the window yourself doesn't make it pop back; pressing Live again reopens it.
  const liveKey = (t: BrowserTab | null) => (t && b.open && !onScreen && t.embeddable === false && !t.popped
    && !isVideoUrl(t.url) && !(youtubeId(t.url) && !t.noEmbed) ? `${t.id}|${t.nonce}|${t.url}` : null);
  const livePopKey = learn && !learn.reader ? liveKey(tab) : null;
  const livePopped = useRef(new Set<string>());
  const popOut = b.popOut;
  const pressLive = () => {
    learn?.setReader(false);
    const key = liveKey(tab);
    if (key && tab) { livePopped.current.add(key); void popOut(tab.id); }
  };
  useEffect(() => {
    if (!livePopKey || livePopped.current.has(livePopKey)) return;
    livePopped.current.add(livePopKey);
    void popOut(Number(livePopKey.split("|")[0]));
  }, [livePopKey, popOut]);

  // Tell the hook where the page area sits, so a popped-out window lands right over it.
  useEffect(() => {
    b.placeRef.current = () => stage.current?.getBoundingClientRect() ?? null;
    b.autoPopRef.current = !learn;
  }, [b.placeRef, b.autoPopRef, learn]);

  // Ask mode (the sparkle in the address bar, or start with "?"): the words go to the assistant, not to Bing.
  const [asking, setAsking] = useState(false);
  const go = (value: string) => {
    const q = value.trim();
    if (onAsk && (asking || q.startsWith("?"))) {
      const question = q.replace(/^\?+\s*/, "");
      if (question) { onAsk(question); setAddress(""); }
      return;
    }
    if (onScreen) {
      const url = normalizeUrl(value);
      if (url && url !== agentUrl && onAgentOpen) { remember(url); onAgentOpen(url); }
      else if (url) b.openUrl(url, "you");
    } else if (tab) b.navigate(tab.id, value);
    else b.openUrl(value, "you");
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
        {onAsk && (
          <button type="button" onClick={() => setAsking((a) => !a)} aria-pressed={asking}
            title={asking ? `Ask ${agent} is on: Enter sends your question to ${agent}, who answers in the chat with sources. Click to search the web instead.` : `Ask ${agent}: get her answer with sources instead of a results page (or start with ?)`}
            aria-label={asking ? `Turn off Ask ${agent}` : `Ask ${agent}`}
            className={`rounded p-1.5 hover:bg-[hsl(var(--border-default))]/40 ${asking ? "text-cyan-400" : "text-[hsl(var(--fg-dim))]"}`}>
            <Sparkles className="h-3.5 w-3.5" />
          </button>
        )}
        <AddressBar value={address} onChange={setAddress} onGo={go}
          placeholder={asking ? `Ask ${agent} anything. She answers with sources` : onScreen ? `Send ${agent} to an address or topic` : learn ? "Address, or a topic to look up" : "Search, type an address, or ? to ask " + agent}
          title={asking ? `Press Enter to ask ${agent}` : onScreen ? `Press Enter to send ${agent} there` : undefined} />
        {tab && (
          <>
            <button type="button" onClick={() => (tab.popped ? void b.popOut(tab.id) : b.reload(tab.id))} title="Reload" aria-label="Reload" className="rounded p-1.5 hover:bg-[hsl(var(--border-default))]/40"><RotateCw className="h-3.5 w-3.5" /></button>
            <button type="button" onClick={() => void b.popOut(tab.id)} title="Open in its own window" aria-label="Open in its own window" className="rounded p-1.5 hover:bg-[hsl(var(--border-default))]/40"><ExternalLink className="h-3.5 w-3.5" /></button>
            {tab.popped && (
              <button type="button" onClick={() => b.setLocked(!b.locked)} aria-pressed={b.locked}
                title={b.locked ? "Locked to the panel: the page window follows the panel and snaps back if moved. Click to unlock." : "Unlocked: you can move the page window anywhere. Click to lock it to the panel."}
                aria-label={b.locked ? "Unlock page window from the panel" : "Lock page window to the panel"}
                className={`rounded p-1.5 hover:bg-[hsl(var(--border-default))]/40 ${b.locked ? "text-cyan-400" : "text-[hsl(var(--fg-dim))]"}`}>
                {b.locked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}
              </button>
            )}
            <button type="button" onClick={() => b.setShare(!b.share)} aria-pressed={b.share} data-slot="panel-share"
              title={b.share
                ? `${agent} sees this panel: each message you send carries one screenshot of what it shows right now (only while the panel is open). It isn't saved. Click to stop.`
                : `Private: ${agent} gets only the page's address and text, no screenshots. Click to let ${agent} see the panel when you send.`}
              aria-label={b.share ? `Stop sending ${agent} screenshots of the panel` : `Let ${agent} see the panel when you send`}
              className={`flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] hover:bg-[hsl(var(--border-default))]/40 ${b.share ? "text-cyan-400" : "text-[hsl(var(--fg-dim))]"}`}>
              {b.share ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              <span className="hidden lg:inline">{b.share ? `${agent} sees this` : "Private"}</span>
            </button>
          </>
        )}
        {learn && (
          <div className="flex rounded-md border border-[hsl(var(--border-default))] p-0.5 text-[11px]" role="group" aria-label="View">
            <button type="button" onClick={() => learn.setReader(true)} aria-pressed={learn.reader} title="Reader: the page's text, where you can highlight and ask about any part"
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${learn.reader ? "bg-[hsl(var(--border-default))]/60" : "text-[hsl(var(--fg-dim))]"}`}>
              <BookOpen className="h-3.5 w-3.5" /> Reader
            </button>
            <button type="button" onClick={pressLive} aria-pressed={!learn.reader} title="Live page: the site as it looks"
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${!learn.reader ? "bg-[hsl(var(--border-default))]/60" : "text-[hsl(var(--fg-dim))]"}`}>
              <Globe className="h-3.5 w-3.5" /> Live
            </button>
          </div>
        )}
        {!(learn && (learn.reader || (tab && isVideoUrl(tab.url)))) && !onScreen && <div className="flex rounded-md border border-[hsl(var(--border-default))] p-0.5">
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
              ? "Type a topic or an address above, or ask in the chat where to start. Pages open here, and the assistant reads along with you (and sees the panel when you send, unless you turn the eye off)."
              : "Pages the assistant visits open here as tabs. Click any link in the chat, or type an address above."}
          </div>
        ) : learn && (learn.reader || isVideoUrl(tab.url)) ? (
          learn.renderReader(tab)
        ) : youtubeId(tab.url) && !tab.noEmbed ? (
          // YouTube won't load in a frame, but its embed player does: play it right here, with sound.
          // Some videos (music videos especially) refuse the embed player; those open in a real window.
          <YouTubePlayer key={`${tab.id}-${tab.nonce}-${tab.url}`} id={youtubeId(tab.url)!} title={tab.url}
            onRefused={() => b.refuseVideo(tab.id)} />
        ) : tab.embeddable === null ? (
          <p className="m-auto text-xs text-[hsl(var(--fg-dim))]">Checking {tab.url}…</p>
        ) : tab.popped ? (
          <div className="m-auto max-w-sm rounded-lg border border-[hsl(var(--border-default))] p-5 text-center text-sm">
            {tab.popped === "opening"
              ? <Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin text-cyan-400" />
              : <AppWindow className="mx-auto mb-2 h-6 w-6 text-cyan-400" />}
            <p className="mb-1 font-medium">{tab.popped === "opening" ? `Opening ${hostOf(tab.url)}…` : "Open in its own window"}</p>
            <p className="mb-4 text-xs text-[hsl(var(--fg-dim))]">
              {tab.noEmbed
                ? "YouTube won't play this video inside the panel, so it opened in a real browser window right over it."
                : `${hostOf(tab.url)} won't load inside the panel, so it opened in a real browser window right over it, where sign-ins work normally.`}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => void b.focusWindow(tab.id)}
                className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-500/25">
                <AppWindow className="h-3.5 w-3.5" /> Bring it forward
              </button>
              <button type="button" onClick={() => b.close(tab.id)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-3 py-1.5 text-xs hover:bg-[hsl(var(--border-default))]/40">
                <X className="h-3.5 w-3.5" /> Close it
              </button>
            </div>
            <p className="mt-3 break-all font-mono text-[10px] text-[hsl(var(--fg-dim))]">{tab.url}</p>
          </div>
        ) : tab.embeddable === false ? (
          <div className="m-auto max-w-sm rounded-lg border border-[hsl(var(--border-default))] p-5 text-center text-sm">
            <ShieldAlert className="mx-auto mb-2 h-6 w-6 text-amber-400" />
            <p className="mb-1 font-medium">{hostOf(tab.url)} won&apos;t load inside the panel</p>
            <p className="mb-4 text-xs text-[hsl(var(--fg-dim))]">Open it in a real browser window over the panel, where sign-ins work normally.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => void b.popOut(tab.id)} autoFocus
                className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-500/25">
                <AppWindow className="h-3.5 w-3.5" /> Open in a window
              </button>
              {onAgentOpen && (
                <button type="button" onClick={() => onAgentOpen(tab.url)} title={`${agent} opens it in ${agent}'s own browser, and you watch it live here`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-3 py-1.5 text-xs hover:bg-[hsl(var(--border-default))]/40">
                  <MonitorPlay className="h-3.5 w-3.5" /> Have {agent} open it
                </button>
              )}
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

/**
 * YouTube's embed player, listening to it: when YouTube says the video can't play
 * inside another page (errors 101, 150, 153) it calls onRefused, and the tab opens
 * the video in a real window instead of showing "This video is unavailable".
 */
function YouTubePlayer({ id, title, onRefused }: { id: string; title: string; onRefused: () => void }) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const refused = useRef(onRefused);
  refused.current = onRefused;
  useEffect(() => {
    let done = false;
    const onMessage = (e: MessageEvent) => {
      if (done || e.source !== frame.current?.contentWindow || !/youtube/.test(e.origin)) return;
      try {
        const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (d?.event === "onError" && [2, 5, 100, 101, 150, 152, 153].includes(Number(d.info))) { done = true; refused.current(); }
      } catch { /* not the player's message */ }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [id]);
  const listen = () => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");
  return (
    <iframe ref={frame} title={title} className="aspect-video w-full max-h-full border-0 bg-black" onLoad={listen}
      src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(typeof window === "undefined" ? "" : window.location.origin)}`}
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
  );
}

/**
 * The address bar: suggests sites you've been to as you type, finishes the address
 * inline (like a regular browser; Delete or Backspace takes the finish back off),
 * and lets you pick with the arrow keys. Enter goes; Esc closes the list.
 */
function AddressBar({ value, onChange, onGo, placeholder, title }: {
  value: string;
  onChange: (v: string) => void;
  onGo: (v: string) => void;
  placeholder: string;
  title?: string;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  const [list, setList] = useState<Visit[]>([]);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(-1);
  const typed = useRef("");
  const finish = useRef<{ from: number; to: number } | null>(null);

  // Put the selection on the inline finish once React has written the value.
  useEffect(() => {
    const f = finish.current;
    const el = input.current;
    if (f && el && document.activeElement === el) el.setSelectionRange(f.from, f.to);
  }, [value]);

  const refresh = (q: string, complete: boolean) => {
    typed.current = q;
    const s = suggest(q);
    setList(s);
    setOpen(s.length > 0);
    setPick(-1);
    finish.current = null;
    if (complete && q.trim() && !/\s/.test(q)) {
      const lead = q.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
      const hit = s.find((v) => bare(v.url).toLowerCase().startsWith(lead.toLowerCase()));
      if (hit && lead) {
        const full = q + bare(hit.url).slice(lead.length);
        if (full !== q) {
          finish.current = { from: q.length, to: full.length };
          onChange(full);
          return;
        }
      }
    }
    onChange(q);
  };

  const choose = (v: Visit) => {
    setOpen(false);
    finish.current = null;
    onChange(v.url);
    onGo(v.url);
    input.current?.blur();
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!list.length) return;
      e.preventDefault();
      setOpen(true);
      const n = e.key === "ArrowDown" ? (pick + 1) % list.length : (pick <= 0 ? list.length - 1 : pick - 1);
      setPick(n);
      finish.current = null;
      onChange(bare(list[n].url));
    } else if (e.key === "Escape") {
      if (open || finish.current) {
        e.preventDefault();
        setOpen(false);
        if (finish.current) { finish.current = null; onChange(typed.current); }
      }
    } else if (e.key === "Delete" && e.shiftKey && pick >= 0 && list[pick]) {
      // Shift+Delete on a highlighted suggestion forgets it, like a regular browser.
      e.preventDefault();
      forget(list[pick].url);
      const s = suggest(typed.current);
      setList(s);
      setPick(-1);
      onChange(typed.current);
    }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); setOpen(false); finish.current = null; onGo(value); input.current?.blur(); }}
      className="relative flex min-w-0 flex-1 items-center rounded-md border border-[hsl(var(--border-default))] px-2 py-1 focus-within:border-cyan-500/50">
      <input ref={input} value={value} spellCheck={false} autoComplete="off"
        onChange={(e) => refresh(e.target.value, (e.nativeEvent as InputEvent).inputType?.startsWith("insert") ?? false)}
        onFocus={(e) => {
          // A new tab offers the sites you go to most; a page's own address just selects for retyping.
          e.target.select();
          typed.current = value;
          const s = value ? [] : suggest("");
          setList(s);
          setOpen(s.length > 0);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKey}
        placeholder={placeholder} title={title}
        role="combobox" aria-expanded={open} aria-controls="address-suggestions" aria-autocomplete="both"
        aria-activedescendant={pick >= 0 ? `address-suggestion-${pick}` : undefined}
        aria-label="Address" className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none" />
      {open && list.length > 0 && (
        <ul id="address-suggestions" role="listbox"
          className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--background))] py-1 shadow-2xl">
          {list.map((v, i) => (
            <li key={v.url} id={`address-suggestion-${i}`} role="option" aria-selected={i === pick}
              onMouseDown={(e) => { e.preventDefault(); choose(v); }} onMouseEnter={() => setPick(i)}
              className={`group flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-xs ${i === pick ? "bg-[hsl(var(--border-default))]/50" : ""}`}>
              <Globe className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))]" />
              <span className="min-w-0 flex-1 truncate font-mono">
                <span className="text-[hsl(var(--fg-primary))]">{hostOf(v.url)}</span>
                <span className="text-[hsl(var(--fg-dim))]">{bare(v.url).slice(hostOf(v.url).length)}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-[10px] text-[hsl(var(--fg-dim))]">
                <Clock className="h-3 w-3" />{v.count > 1 ? `${v.count} visits` : "visited"}
              </span>
              <button type="button" aria-label={`Forget ${bare(v.url)}`} title="Forget this site"
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); forget(v.url); const s = suggest(typed.current); setList(s); setOpen(s.length > 0); }}
                className="rounded p-0.5 text-[hsl(var(--fg-dim))] opacity-0 hover:bg-[hsl(var(--border-default))]/60 group-hover:opacity-100">
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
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