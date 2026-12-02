"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Learning Station state for the Chat page: whether it's on, the readable
 * text of the page you're on, and the study session so far (pages visited,
 * highlights, notes saved to Memory). The session is kept in this browser
 * until you start a new one; "Save session" writes it to Memory.
 */

export type LearnPage = { url: string; title: string; description?: string; text: string; words: number; cut?: boolean };
export type Visit = { url: string; title: string; at: number };
export type Highlight = { text: string; url: string; title: string; at: number };
export type SavedNote = { title: string; at: number };
export type LearnSession = { started: number; topic?: string; pages: Visit[]; highlights: Highlight[]; saved: SavedNote[] };

const KEY = "aos.learn";
const fresh = (): LearnSession => ({ started: Date.now(), pages: [], highlights: [], saved: [] });

export const LEARN_PROMPTS = [
  { key: "explain", label: "Explain this page", prompt: "Explain this page to me in plain words. Start with the big idea, then the parts that matter most." },
  { key: "summary", label: "Summarize", prompt: "Summarize this page in five bullets, then tell me the one thing I should remember." },
  { key: "quiz", label: "Quiz me", prompt: "Quiz me on this page. One question at a time, and wait for my answer." },
  { key: "terms", label: "Key terms", prompt: "List the key terms on this page, each with a one-line meaning in plain words." },
  { key: "notes", label: "Make notes", prompt: "Write study notes on this page that I can keep: the big idea, key points, terms, and open questions. Markdown, no intro." },
  { key: "next", label: "Go deeper", prompt: "What should I read next to go deeper on this? Give me three links, each with one line on why." },
] as const;

export function useLearning(token: string, activeUrl: string | null) {
  const [on, setOn] = useState(false);
  const [reader, setReader] = useState(true);
  const [session, setSession] = useState<LearnSession>(fresh);
  const [page, setPage] = useState<{ url: string; loading: boolean; data?: LearnPage; error?: string } | null>(null);
  const cache = useRef(new Map<string, LearnPage>());
  const loaded = useRef(false);

  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as { on?: boolean; reader?: boolean; session?: LearnSession } | null;
      if (s?.session?.pages) setSession(s.session);
      if (typeof s?.on === "boolean") setOn(s.on);
      if (typeof s?.reader === "boolean") setReader(s.reader);
    } catch { /* fresh session */ }
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    try { localStorage.setItem(KEY, JSON.stringify({ on, reader, session })); } catch { /* not remembered */ }
  }, [on, reader, session]);

  // Read the page you're on (server side), and log the visit.
  useEffect(() => {
    if (!on || !activeUrl) { setPage(null); return; }
    const hit = cache.current.get(activeUrl);
    if (hit) { setPage({ url: activeUrl, loading: false, data: hit }); return; }
    let live = true;
    setPage({ url: activeUrl, loading: true });
    fetch(`/api/learn/page?url=${encodeURIComponent(activeUrl)}`, { headers: { authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((d: LearnPage & { error?: string }) => {
        if (!live) return;
        if (d.error) { setPage({ url: activeUrl, loading: false, error: d.error }); return; }
        cache.current.set(activeUrl, d);
        setPage({ url: activeUrl, loading: false, data: d });
      })
      .catch(() => { if (live) setPage({ url: activeUrl, loading: false, error: "Couldn't reach the Console." }); });
    return () => { live = false; };
  }, [on, activeUrl, token]);

  const title = page?.data?.title ?? null;
  useEffect(() => {
    if (!on || !activeUrl) return;
    setSession((s) => {
      const last = s.pages[s.pages.length - 1];
      const name = title ?? hostOf(activeUrl);
      if (last?.url === activeUrl) return last.title === name ? s : { ...s, pages: [...s.pages.slice(0, -1), { ...last, title: name }] };
      return { ...s, pages: [...s.pages.filter((p) => p.url !== activeUrl), { url: activeUrl, title: name, at: Date.now() }].slice(-60) };
    });
  }, [on, activeUrl, title]);

  const highlight = useCallback((text: string) => {
    const t = text.trim().slice(0, 2000);
    if (!t || !activeUrl) return;
    setSession((s) => ({ ...s, highlights: [...s.highlights, { text: t, url: activeUrl, title: title ?? hostOf(activeUrl), at: Date.now() }].slice(-100) }));
  }, [activeUrl, title]);

  const removeHighlight = useCallback((at: number) => setSession((s) => ({ ...s, highlights: s.highlights.filter((h) => h.at !== at) })), []);

  /** Save markdown to Memory (it lands in the Wiki and the Brain, tagged learning). */
  const save = useCallback(async (noteTitle: string, text: string) => {
    const r = await fetch("/api/memory", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: text.slice(0, 19_000), title: noteTitle.slice(0, 120), tags: ["learning"] }),
    });
    const d = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok || d.error) throw new Error(d.error ?? `save ${r.status}`);
    setSession((s) => ({ ...s, saved: [...s.saved, { title: noteTitle, at: Date.now() }] }));
  }, [token]);

  /** The whole session as one note: pages, highlights. */
  const sessionNote = useCallback((): { title: string; text: string } => {
    const day = new Date(session.started).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    const first = session.pages[0]?.title.replace(/\s+[-|–—]\s+[^-|–—]+$/, "");
    const topic = session.topic || first || "Learning session";
    const lines = [`Learning session, ${day}.`, "", "## Pages", ...session.pages.map((p) => `- [${p.title.replace(/[[\]]/g, "")}](${p.url})`)];
    if (session.highlights.length) {
      lines.push("", "## Highlights");
      for (const h of session.highlights) lines.push("", `> ${h.text.replace(/\n+/g, " ")}`, `> from [${h.title.replace(/[[\]]/g, "")}](${h.url})`);
    }
    return { title: `Learning: ${topic}`, text: lines.join("\n") };
  }, [session]);

  const newSession = useCallback(() => setSession(fresh()), []);
  const setTopic = useCallback((topic: string) => setSession((s) => (s.topic ? s : { ...s, topic: topic.slice(0, 80) })), []);

  return { on, setOn, reader, setReader, page, session, highlight, removeHighlight, save, sessionNote, newSession, setTopic };
}

export type Learning = ReturnType<typeof useLearning>;

export function hostOf(url: string): string {
  try { const u = new URL(url); return u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname : ""); } catch { return url; }
}
