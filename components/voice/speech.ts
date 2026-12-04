"use client";

import { useSyncExternalStore } from "react";

/**
 * The one speech player for the whole app: every window, tab and page shares it.
 *
 * Before this, each speaker made its own Audio element (chat replies, the voice
 * dock, the orb, the brain view, the thread heads-up), so a heads-up could start
 * on top of a reply, and a second app window read its replies over the first.
 *
 * Rules:
 * - One <audio> element per window, and one owner at a time across windows. A new
 *   reply claims the player, which cuts whatever was playing here and in every
 *   other window (BroadcastChannel).
 * - Speech with a key (a message id, a run id) is said once, ever: the key is
 *   reserved in localStorage under a Web Lock, so re-renders, reconnects, extra
 *   listeners and a second window can't say it twice.
 * - Notices (thread reports, "heads up" lines) never talk over anyone: they wait
 *   until nothing is speaking and nobody is talking, and are dropped if that takes
 *   too long or the user barges in.
 * - bargeIn(): the user started talking. Everything stops at once, everywhere.
 *
 * State lives on globalThis so a hot reload re-uses the same element and channel
 * instead of leaving an orphan player running.
 */

export type Kind = "reply" | "notice";

export interface Claim {
  /** Still the owner (nobody cut in). */
  active(): boolean;
  /** Play one clip on the shared element; resolves when it ends, fails, or is cut. */
  play(url: string): Promise<void>;
  /** Done speaking: stop (if still playing) and free the player. */
  release(): void;
}

type Owner = { n: number; kind: Kind; onCut?: () => void };
type Notice = { key: string; render: () => Promise<string | null>; at: number };
type Msg =
  | { t: "cut"; win: string }
  | { t: "barge"; win: string }
  | { t: "state"; win: string; busy: boolean; hearing: boolean }
  | { t: "said"; win: string; key: string };

const CHANNEL = "aos-speech";
const SAID_KEY = "aos.speech.said";
const SAID_TTL_MS = 12 * 60 * 60_000;
const SAID_MAX = 400;
/** Another window that stops reporting is treated as quiet after this. */
const REMOTE_TTL_MS = 12_000;
const BEAT_MS = 4_000;
/** A notice that can't get a word in for this long is skipped (its card is still on screen). */
const NOTICE_WAIT_MS = 90_000;
const NOTICE_GAP_MS = 500;

type State = {
  win: string;
  audio: HTMLAudioElement | null;
  chan: BroadcastChannel | null;
  owner: Owner | null;
  seq: number;
  clip: number;
  finish: (() => void) | null;
  playing: boolean;
  hearing: boolean;
  remote: Map<string, { until: number; busy: boolean; hearing: boolean }>;
  said: Set<string>;
  notices: Notice[];
  draining: boolean;
  listeners: Set<() => void>;
  busy: boolean;
  beat: ReturnType<typeof setInterval> | null;
};

function state(): State {
  const g = globalThis as unknown as { __aosSpeech?: State };
  if (!g.__aosSpeech) {
    g.__aosSpeech = {
      win: Math.random().toString(36).slice(2, 10),
      audio: null, chan: null, owner: null, seq: 0, clip: 0, finish: null, playing: false, hearing: false,
      remote: new Map(), said: new Set(), notices: [], draining: false, listeners: new Set(), busy: false, beat: null,
    };
    connect(g.__aosSpeech);
  }
  return g.__aosSpeech;
}

function connect(s: State) {
  if (typeof window === "undefined") return;
  try {
    s.chan = new BroadcastChannel(CHANNEL);
    s.chan.onmessage = (e: MessageEvent<Msg>) => {
      const m = e.data;
      if (!m || m.win === s.win) return;
      if (m.t === "cut") halt(s, true);
      else if (m.t === "barge") { s.notices.length = 0; halt(s, true); }
      else if (m.t === "said") s.said.add(m.key);
      else if (m.t === "state") {
        if (m.busy || m.hearing) s.remote.set(m.win, { until: Date.now() + REMOTE_TTL_MS, busy: m.busy, hearing: m.hearing });
        else s.remote.delete(m.win);
        notify(s);
      }
    };
  } catch { /* no BroadcastChannel: one window still gets one voice */ }
  window.addEventListener("pagehide", () => { halt(s, false); post(s, { t: "state", busy: false, hearing: false }); });
}

type Out = Msg extends infer M ? (M extends { win: string } ? Omit<M, "win"> : never) : never;

function post(s: State, m: Out) {
  try { s.chan?.postMessage({ ...m, win: s.win }); } catch { /* window closing */ }
}

function remoteBusy(s: State, hearing: boolean): boolean {
  const now = Date.now();
  for (const [w, r] of s.remote) {
    if (r.until < now) { s.remote.delete(w); continue; }
    if (r.busy || (hearing && r.hearing)) return true;
  }
  return false;
}

function notify(s: State) {
  const busy = !!s.owner || remoteBusy(s, false);
  if (busy !== s.busy) { s.busy = busy; s.listeners.forEach((f) => f()); }
}

/** Tell the other windows whether this one holds the player or hears the user (and keep telling them while it does). */
function announce(s: State) {
  const busy = !!s.owner;
  post(s, { t: "state", busy, hearing: s.hearing });
  if ((busy || s.hearing) && !s.beat) s.beat = setInterval(() => post(s, { t: "state", busy: !!s.owner, hearing: s.hearing }), BEAT_MS);
  if (!busy && !s.hearing && s.beat) { clearInterval(s.beat); s.beat = null; }
  notify(s);
}

/** Stop this window's audio and free the player. `cut`: tell the owner someone else took over. */
function halt(s: State, cut: boolean) {
  const o = s.owner;
  s.owner = null;
  s.clip++;
  try { s.audio?.pause(); } catch { /* nothing loaded */ }
  s.playing = false;
  const f = s.finish;
  s.finish = null;
  f?.();
  if (o) announce(s);
  if (cut) o?.onCut?.();
}

function element(s: State): HTMLAudioElement {
  if (!s.audio) { s.audio = new Audio(); s.audio.preload = "auto"; }
  return s.audio;
}

// ---- said-once keys ----------------------------------------------------------

function readSaid(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(SAID_KEY) ?? "{}") as Record<string, number>; } catch { return {}; }
}

/** Mark `key` as said; false if it already was (here, in another window, or before a reload). */
function markSaid(s: State, key: string): boolean {
  if (s.said.has(key)) return false;
  const m = readSaid();
  if (m[key]) { s.said.add(key); return false; }
  const now = Date.now();
  m[key] = now;
  const keep = Object.entries(m).filter(([, t]) => now - t < SAID_TTL_MS).sort((a, b) => b[1] - a[1]).slice(0, SAID_MAX);
  try { localStorage.setItem(SAID_KEY, JSON.stringify(Object.fromEntries(keep))); } catch { /* memory only */ }
  s.said.add(key);
  post(s, { t: "said", key });
  return true;
}

/** markSaid under a cross-window lock, so two windows seeing the same event can't both win. */
async function reserve(s: State, key: string): Promise<boolean> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks) return markSaid(s, key);
  try { return await locks.request("aos-speech-said", () => markSaid(s, key)); } catch { return markSaid(s, key); }
}

/** True once `key` has been spoken (or reserved) anywhere. */
export function wasSaid(key: string): boolean {
  const s = state();
  return s.said.has(key) || !!readSaid()[key];
}

// ---- the player ----------------------------------------------------------------

function take(s: State, kind: Kind, onCut?: () => void): Claim {
  halt(s, true); // whatever this window was saying stops
  post(s, { t: "cut" }); // and so does every other window
  const me: Owner = { n: ++s.seq, kind, onCut };
  s.owner = me;
  announce(s);
  return {
    active: () => s.owner === me,
    play: (url) => new Promise<void>((done) => {
      if (s.owner !== me) { done(); return; }
      const a = element(s);
      const id = ++s.clip;
      try { a.pause(); } catch { /* idle */ }
      const end = () => {
        if (s.clip !== id || !s.finish) return;
        s.finish = null;
        s.playing = false;
        done();
      };
      s.finish = () => done();
      a.onended = end;
      a.onerror = end;
      a.src = url;
      s.playing = true;
      a.play().catch(end);
    }),
    release: () => { if (s.owner === me) halt(s, false); },
  };
}

/**
 * Take the player for a reply (or anything the user asked to hear now). Cuts
 * whatever is playing in any window. With a `key`, returns null when that key
 * was already spoken, so the same message is never read twice.
 */
export function claim(opts: { kind?: Kind; key?: string; onCut?: () => void } = {}): Claim | null {
  const s = state();
  if (opts.key && !markSaid(s, opts.key)) return null;
  return take(s, opts.kind ?? "reply", opts.onCut);
}

/** Something is being said in some window (or a reply holds the player). */
export function speechBusy(): boolean {
  const s = state();
  return !!s.owner || remoteBusy(s, false);
}

/**
 * Say a short notice (a thread report, a "heads up") without talking over
 * anyone: it waits until nothing is speaking and the user isn't talking, is said
 * once across all windows, and is dropped if it can't get a word in.
 */
export function speakNotice(key: string, render: () => Promise<string | null>) {
  const s = state();
  if (s.said.has(key) || s.notices.some((n) => n.key === key)) return;
  s.notices.push({ key, render, at: Date.now() });
  void drain(s);
}

async function drain(s: State) {
  if (s.draining) return;
  s.draining = true;
  try {
    while (s.notices.length) {
      const n = s.notices[0];
      if (Date.now() - n.at > NOTICE_WAIT_MS) { s.notices.shift(); continue; }
      if (s.owner || s.hearing || remoteBusy(s, true)) { await sleep(400); continue; }
      s.notices.shift();
      if (!(await reserve(s, n.key))) continue; // another window has it
      const url = await n.render().catch(() => null);
      // A reply may have started while the clip rendered: then the notice is skipped, not played over it.
      if (!url || s.owner || s.hearing || remoteBusy(s, true)) { if (url) URL.revokeObjectURL(url); continue; }
      const c = take(s, "notice");
      await c.play(url);
      c.release();
      URL.revokeObjectURL(url);
      await sleep(NOTICE_GAP_MS);
    }
  } finally {
    s.draining = false;
  }
}

/** Stop all speech in every window (the user pressed stop / Esc). */
export function stopAllSpeech() {
  const s = state();
  halt(s, true);
  post(s, { t: "cut" });
}

/** The user started talking (mic, push-to-talk, wake word): stop speaking now, everywhere, and drop pending notices. */
export function bargeIn() {
  const s = state();
  s.notices.length = 0;
  halt(s, true);
  post(s, { t: "barge" });
}

/** The mic is open and taking the user's words: notices hold off until it closes. */
export function setHearing(on: boolean) {
  const s = state();
  if (s.hearing === on) return;
  s.hearing = on;
  announce(s);
}

/** React: true while anything is being said in any window. */
export function useSpeechBusy(): boolean {
  return useSyncExternalStore(
    (f) => { const s = state(); s.listeners.add(f); return () => { s.listeners.delete(f); }; },
    () => state().busy,
    () => false,
  );
}

/** Render text in the assistant's voice (/api/voice) to an object URL. */
export async function renderVoice(token: string, text: string): Promise<string> {
  const r = await fetch("/api/voice", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ text }),
  });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `voice ${r.status}`);
  return URL.createObjectURL(await r.blob());
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
