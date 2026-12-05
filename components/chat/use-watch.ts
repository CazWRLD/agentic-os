"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Live commentary for the Learning Station: the assistant watches along and
 * says what it thinks.
 *
 *   video   follows the video open in the station, using its transcript and
 *           where you are in it (no screenshots).
 *   screen  you share a screen, window or tab (the browser asks you which);
 *           a screenshot goes to the assistant every so often, only when the
 *           screen changed, and is deleted once it has looked.
 *
 * Nothing is watched until you start it, a banner shows while it runs, and
 * stopping (or ending the share from the browser) stops everything.
 */

export type WatchMode = "screen" | "video";
export type Thought = { at: number; text: string; mode: WatchMode; frame?: string; videoAt?: number };
export const PACES = [15, 30, 60, 120] as const;

const KEY = "aos.learn.watch";

export function useWatch(token: string, opts: {
  /** The video link open in the station, and where you are in it. */
  videoUrl: () => string | null;
  videoAt: () => number | null;
  title: () => string | null;
  /** Say a thought out loud (when voice is on); false when it can't speak right now. */
  speak: (text: string) => void;
  /** Hold off while a chat reply is running or being read. */
  busy: () => boolean;
}) {
  const [mode, setMode] = useState<WatchMode | null>(null);
  const [paused, setPaused] = useState(false);
  const [pace, setPace] = useState<number>(30);
  const [aloud, setAloud] = useState(true);
  const [thinking, setThinking] = useState(false);
  const [thoughts, setThoughts] = useState<Thought[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastFrame, setLastFrame] = useState<string | null>(null);

  const stream = useRef<MediaStream | null>(null);
  /** Screen watching from the browser panel: grabs what the panel shows (no screen picker). */
  const panel = useRef<(() => Promise<string | null>) | null>(null);
  const vid = useRef<HTMLVideoElement | null>(null);
  const lastThumb = useRef<Uint8ClampedArray | null>(null);
  const lastSent = useRef(0);
  const since = useRef<number | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const o = useRef(opts);
  o.current = opts;
  const st = useRef({ mode, paused, pace, aloud, thoughts });
  st.current = { mode, paused, pace, aloud, thoughts };

  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { pace?: number; aloud?: boolean };
      if (typeof s.pace === "number") setPace(s.pace);
      if (typeof s.aloud === "boolean") setAloud(s.aloud);
    } catch { /* defaults */ }
  }, []);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify({ pace, aloud })); } catch { /* not remembered */ } }, [pace, aloud]);

  const stop = useCallback(() => {
    inflight.current?.abort();
    inflight.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (vid.current) { vid.current.srcObject = null; vid.current = null; }
    panel.current = null;
    lastThumb.current = null;
    since.current = null;
    setMode(null);
    setPaused(false);
    setThinking(false);
    setLastFrame(null);
  }, []);

  /** A frame of the shared screen as a JPEG, and a tiny grey thumbnail to tell if it changed. */
  const grab = useCallback((): { jpeg: string; thumb: Uint8ClampedArray } | null => {
    const v = vid.current;
    if (!v || !v.videoWidth) return null;
    const scale = Math.min(1, 1280 / v.videoWidth);
    const c = document.createElement("canvas");
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    const t = document.createElement("canvas");
    t.width = 32; t.height = 18;
    const tx = t.getContext("2d")!;
    tx.drawImage(v, 0, 0, 32, 18);
    const px = tx.getImageData(0, 0, 32, 18).data;
    const grey = new Uint8ClampedArray(32 * 18);
    for (let i = 0; i < grey.length; i++) grey[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
    return { jpeg: c.toDataURL("image/jpeg", 0.72), thumb: grey };
  }, []);

  /** The browser panel's picture as a JPEG, and its grey thumbnail. */
  const grabPanel = async (get: () => Promise<string | null>): Promise<{ jpeg: string; thumb: Uint8ClampedArray } | null> => {
    const jpeg = await get().catch(() => null);
    if (!jpeg) return null;
    const img = new Image();
    img.src = jpeg;
    try { await img.decode(); } catch { return null; }
    const t = document.createElement("canvas");
    t.width = 32; t.height = 18;
    const tx = t.getContext("2d")!;
    tx.drawImage(img, 0, 0, 32, 18);
    const px = tx.getImageData(0, 0, 32, 18).data;
    const grey = new Uint8ClampedArray(32 * 18);
    for (let i = 0; i < grey.length; i++) grey[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
    return { jpeg, thumb: grey };
  };

  const changed = (a: Uint8ClampedArray | null, b: Uint8ClampedArray) => {
    if (!a) return true;
    let diff = 0;
    for (let i = 0; i < b.length; i++) diff += Math.abs(a[i] - b[i]);
    return diff / b.length > 4; // average change per pixel, out of 255
  };

  const tick = useCallback(async (force = false) => {
    const s = st.current;
    if (!s.mode || (s.paused && !force) || inflight.current) return;
    if (!force && (o.current.busy() || Date.now() - lastSent.current < s.pace * 1000 - 500)) return;

    let body: Record<string, unknown>;
    let frame: string | undefined;
    let at: number | undefined;
    if (s.mode === "video") {
      const url = o.current.videoUrl();
      const now = o.current.videoAt();
      if (!url || now === null) return;
      // Only when the video moved on: a paused video gets no new thoughts.
      if (!force && since.current !== null && Math.abs(now - since.current) < Math.min(10, s.pace / 2)) return;
      at = now;
      body = { mode: "video", url, at: now, since: since.current ?? Math.max(0, now - s.pace * 1.5) };
    } else {
      const g = panel.current ? await grabPanel(panel.current) : grab();
      if (!g || !st.current.mode) return;
      // Same screen as last time: skip unless it's been a while.
      if (!force && !changed(lastThumb.current, g.thumb) && Date.now() - lastSent.current < s.pace * 3000) return;
      lastThumb.current = g.thumb;
      frame = g.jpeg;
      setLastFrame(frame);
      body = { mode: "screen", image: frame, title: o.current.title() };
    }
    body.recent = s.thoughts.slice(-4).map((t) => t.text);

    lastSent.current = Date.now();
    const ctl = new AbortController();
    inflight.current = ctl;
    setThinking(true);
    try {
      const r = await fetch("/api/learn/watch", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      const d = (await r.json()) as { comment?: string; pass?: boolean; error?: string };
      if (ctl.signal.aborted || !st.current.mode) return;
      if (at !== undefined) since.current = at;
      if (d.error) { setError(d.error); return; }
      setError(null);
      if (d.comment) {
        const text = d.comment;
        setThoughts((ts) => [...ts, { at: Date.now(), text, mode: s.mode!, frame: s.mode === "screen" ? frame : undefined, videoAt: at }].slice(-50));
        if (st.current.aloud) o.current.speak(text);
      }
    } catch (e) {
      if (!ctl.signal.aborted) setError((e as Error).message);
    } finally {
      if (inflight.current === ctl) inflight.current = null;
      setThinking(false);
    }
  }, [grab, token]);

  // The clock: check every few seconds; tick() decides whether it's time.
  useEffect(() => {
    if (!mode) return;
    const id = setInterval(() => void tick(), 3000);
    return () => clearInterval(id);
  }, [mode, tick]);

  const startScreen = useCallback(async () => {
    setError(null);
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 2 }, audio: false });
      stop();
      stream.current = s;
      const v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.srcObject = s;
      await v.play();
      vid.current = v;
      // Ending the share from the browser's own bar stops watching too.
      s.getVideoTracks()[0]?.addEventListener("ended", () => stop());
      lastSent.current = 0;
      setMode("screen");
      setTimeout(() => void tick(true), 1500);
    } catch (e) {
      const err = e as Error;
      if (err.name === "NotAllowedError") setError("Screen sharing was cancelled, or this browser window doesn't allow it. Try the Console in Chrome or Edge.");
      else if (err.name !== "AbortError") setError(err.message);
    }
  }, [stop, tick]);

  /** Watch what the browser panel shows (its "sees this" switch is on). */
  const startPanel = useCallback((get: () => Promise<string | null>) => {
    stop();
    setError(null);
    panel.current = get;
    lastSent.current = 0;
    setMode("screen");
    setTimeout(() => void tick(true), 1500);
  }, [stop, tick]);

  const startVideo = useCallback(() => {
    stop();
    setError(null);
    lastSent.current = Date.now(); // first thought after one pace of watching
    since.current = o.current.videoAt();
    setMode("video");
  }, [stop]);

  useEffect(() => stop, [stop]);

  return {
    mode, paused, setPaused, pace, setPace, aloud, setAloud, thinking, thoughts, error, lastFrame,
    startScreen, startPanel, startVideo, stop, now: () => void tick(true), clear: () => setThoughts([]),
  };
}

export type Watch = ReturnType<typeof useWatch>;
