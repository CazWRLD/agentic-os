"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { claim, renderVoice, speakNotice, type Claim } from "./speech";

const KEY = "aos.voice.enabled";

/**
 * Plays text in the assistant's voice via /api/voice, on the app's one shared
 * player (./speech): starting here stops whatever else is speaking, in any window.
 */
export function useVoice(token: string) {
  const [enabled, setEnabled] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const held = useRef<Claim | null>(null);

  useEffect(() => {
    try {
      const v = localStorage.getItem(KEY);
      if (v !== null) setEnabled(v === "1");
    } catch { /* storage blocked: keep default */ }
  }, []);

  const stop = useCallback(() => {
    held.current?.release();
    held.current = null;
    setSpeaking(false);
  }, []);

  const toggle = useCallback(() => {
    setEnabled((on) => {
      try { localStorage.setItem(KEY, on ? "0" : "1"); } catch { /* ignore */ }
      if (on) stop();
      return !on;
    });
  }, [stop]);

  /**
   * Say `text` now (cuts anything playing). With `notice`, it's an announcement
   * instead: said once per key across windows, and only when nobody is speaking.
   */
  const speak = useCallback(async (text: string, opts?: { notice?: string }) => {
    if (opts?.notice) { speakNotice(opts.notice, () => renderVoice(token, text).catch(() => null)); return; }
    stop();
    setError(null);
    const c = claim({ onCut: () => { if (held.current === c) { held.current = null; setSpeaking(false); } } });
    if (!c) return;
    held.current = c;
    setSpeaking(true);
    let url: string | null = null;
    try {
      url = await renderVoice(token, text);
      if (c.active()) await c.play(url);
    } catch (e) {
      if (c.active()) setError((e as Error).message);
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (held.current === c) { c.release(); held.current = null; setSpeaking(false); }
    }
  }, [token, stop]);

  useEffect(() => stop, [stop]);
  return { enabled, toggle, speak, stop, speaking, error };
}

/** Plain text worth reading aloud from a rendered teardown: the summary quote, then "The answer". */
export function speakableFromHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const parts: string[] = [];
  const quote = doc.querySelector("blockquote")?.textContent?.trim();
  if (quote) parts.push(quote);
  const answer = [...doc.querySelectorAll("h2")].find((h) => /answer/i.test(h.textContent ?? ""));
  for (let n = answer?.nextElementSibling; n && n.tagName !== "H2"; n = n.nextElementSibling) {
    parts.push(n.textContent?.trim() ?? "");
  }
  const text = parts.filter(Boolean).join(" ");
  return text || (doc.body.textContent ?? "").trim().slice(0, 1200);
}
