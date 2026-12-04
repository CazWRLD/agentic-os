"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { claim, type Claim } from "@/components/voice/speech";

const KEY = "aos.chat.speak";
/** Long replies: read this much, then leave the rest on screen. */
const MAX_PER_REPLY = 2400;
/** Render this many clips ahead of the one playing (each takes a few seconds). */
const AHEAD = 3;

type Clip = { text: string; url?: Promise<string | null> };

/** Markdown → what a person would say: no code, tables, URLs or formatting marks. */
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .split("\n")
    .filter((l) => !/^\s*\|/.test(l) && !/^\s*[-=]{3,}\s*$/.test(l))
    .join("\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]+?)\1/g, "$2")
    .replace(/^>\s?/gm, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Split into sentences, then group: a short first clip so speech starts fast, then ~300-char clips. */
function chunk(text: string, first: boolean): string[] {
  const sentences = text.split(/(?<=[.!?:])\s+|\n+/).map((s) => s.trim()).filter((s) => /[a-z0-9]/i.test(s));
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    const limit = first && out.length === 0 ? 1 : 300;
    if (cur && (limit === 1 || cur.length + s.length > limit)) { out.push(cur); cur = ""; }
    cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Reads the assistant's replies aloud in the Hermes voice (/api/voice), the
 * same voice as the voice dock. Text is fed in as it streams; finished
 * sentences are rendered a few clips ahead and played in order.
 *
 * A reply holds the app's one shared player (components/voice/speech) from
 * begin() until its last clip ends: starting it cuts anything else speaking in
 * any window, and anything that starts after it (another reply, the user's
 * mic) cuts it in turn.
 */
export function useReplyVoice(token: string) {
  const [enabled, setEnabled] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const gen = useRef(0);
  const queue = useRef<Clip[]>([]);
  const held = useRef<Claim | null>(null);
  const done = useRef(false); // the whole reply has been fed
  const playing = useRef(false);
  const consumed = useRef(0);
  const said = useRef(0);
  const urls = useRef<string[]>([]);

  useEffect(() => {
    try { const v = localStorage.getItem(KEY); if (v !== null) setEnabled(v === "1"); } catch { /* default on */ }
  }, []);

  const render = useCallback((text: string, g: number): Promise<string | null> =>
    fetch("/api/voice", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ text }),
    }).then(async (r) => {
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `voice ${r.status}`);
      if (g !== gen.current) return null;
      const u = URL.createObjectURL(await r.blob());
      urls.current.push(u);
      return u;
    }).catch((e: Error) => { if (g === gen.current) setError(e.message); return null; }), [token]);

  const prefetch = useCallback(() => {
    queue.current.slice(0, AHEAD).forEach((c) => { if (!c.url) c.url = render(c.text, gen.current); });
  }, [render]);

  /** The reply is over (or was cut): hand the shared player back. */
  const free = useCallback(() => {
    held.current?.release();
    held.current = null;
  }, []);

  const pump = useCallback(async () => {
    if (playing.current) return;
    const g = gen.current;
    playing.current = true;
    setSpeaking(true);
    while (queue.current.length && g === gen.current) {
      prefetch();
      const clip = queue.current[0];
      const url = await clip.url;
      if (g !== gen.current) break;
      queue.current.shift();
      prefetch();
      if (!url) continue;
      const c = held.current;
      if (!c || !c.active()) break; // someone else has the player now
      await c.play(url);
    }
    if (g === gen.current) {
      playing.current = false;
      setSpeaking(false);
      if (done.current && !queue.current.length) free();
    }
  }, [prefetch, free]);

  /** Drop this reply's speech: its queue, its clips, and the player. */
  const reset = useCallback(() => {
    gen.current++;
    queue.current = [];
    playing.current = false;
    setSpeaking(false);
    urls.current.splice(0).forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const stop = useCallback(() => { reset(); free(); }, [reset, free]);

  /**
   * Start a new reply: drop whatever was being said, here or in any other
   * window, and take the player. `key` (the message id) makes sure the same
   * reply is never read twice; `force` reads it even with auto-read off.
   */
  const begin = useCallback((opts: { key?: string; force?: boolean } = {}) => {
    stop();
    consumed.current = 0;
    said.current = 0;
    done.current = false;
    setError(null);
    if (!enabled && !opts.force) return;
    const c = claim({
      key: opts.key,
      // Cut in on (a newer reply, the user's mic): stop quietly, keep nothing queued.
      onCut: () => { if (held.current === c) { held.current = null; reset(); } },
    });
    held.current = c;
  }, [enabled, stop, reset]);

  const enqueue = useCallback((raw: string, first: boolean) => {
    if (!held.current?.active()) return;
    const text = speakable(raw);
    if (!text) return;
    let room = MAX_PER_REPLY - said.current;
    for (const c of chunk(text, first)) {
      if (room <= 0) break;
      const piece = c.length > room ? `${c.slice(0, room)}…` : c;
      queue.current.push({ text: piece });
      said.current += piece.length;
      room -= piece.length;
    }
    if (room <= 0 && Number.isFinite(said.current)) {
      queue.current.push({ text: "The rest is on screen." });
      said.current = Infinity;
    }
    void pump();
  }, [pump]);

  /**
   * Feed the reply so far. While it streams, only finished sentences are
   * spoken, and never the inside of an open code block; `final` flushes the rest.
   */
  const feed = useCallback((full: string, final: boolean) => {
    if (!held.current) return;
    let end = full.length;
    if (!final) {
      const tail = full.slice(consumed.current);
      let cut = -1;
      const re = /[.!?:](?=\s)|\n/g;
      for (let m = re.exec(tail); m; m = re.exec(tail)) cut = m.index + 1;
      if (cut < 0) return;
      end = consumed.current + cut;
      const fences = (full.slice(0, end).match(/```/g) ?? []).length;
      if (fences % 2) end = full.lastIndexOf("```", end);
      if (end <= consumed.current) return;
    }
    const piece = full.slice(consumed.current, end);
    const first = consumed.current === 0 || said.current === 0;
    consumed.current = end;
    if (final) done.current = true;
    if (piece) enqueue(piece, first);
    if (final && !playing.current && !queue.current.length) free();
  }, [enqueue, free]);

  /** Read one whole reply now (the per-message speaker button). */
  const readAloud = useCallback((full: string) => {
    begin({ force: true });
    done.current = true;
    enqueue(full, true);
    if (!playing.current && !queue.current.length) free();
  }, [begin, enqueue, free]);

  /** No more text is coming for this reply (it failed, or the page stopped following it): let it finish what's queued, then free the player. */
  const finish = useCallback(() => {
    done.current = true;
    if (!playing.current && !queue.current.length) free();
  }, [free]);

  const toggle = useCallback(() => {
    setEnabled((on) => {
      try { localStorage.setItem(KEY, on ? "0" : "1"); } catch { /* not remembered */ }
      if (on) stop();
      return !on;
    });
  }, [stop]);

  useEffect(() => stop, [stop]);
  return { enabled, toggle, speaking, error, begin, feed, readAloud, finish, stop };
}
