"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Shared, in-page state about the assistant's running chats (tasks).
 *
 * The Chat page sets `runWatch.thread` while you're watching a turn live, so
 * the task notifier doesn't ping you about the reply you're already reading.
 * The Projects page puts the chats open in its panes in `runWatch.panes`.
 */
export const runWatch: { thread: string | null; panes: Set<string> } = { thread: null, panes: new Set() };

/** True when a page is showing this chat live (the Chat page, or a pane on the Projects page). */
export const isWatched = (threadId: string) => runWatch.thread === threadId || runWatch.panes.has(threadId);

export type RunSummary = {
  thread_id: string;
  title: string;
  project?: string;
  project_name?: string;
  background: boolean;
  report_to?: string;
  approval?: boolean;
  queued?: number;
  status: "running" | "done" | "stopped" | "error";
  started: number;
  ended?: number;
  doing?: string;
  plan?: { done: number; total: number };
  preview?: string;
  asks?: boolean;
  error?: string;
};

const SEEN_KEY = "aos.tasks.seen";

export function seenTasks(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]); } catch { return new Set(); }
}
export function markSeen(key: string) {
  try {
    const s = [...seenTasks(), key].slice(-200);
    localStorage.setItem(SEEN_KEY, JSON.stringify(s));
  } catch { /* not remembered */ }
}
/** One finished run, as a key: a chat can finish several turns. */
export const runKey = (r: RunSummary) => `${r.thread_id}:${r.started}`;

/** Ask for permission to show desktop notifications (call from a click). */
export function askNotify() {
  try { if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission(); } catch { /* not supported */ }
}

/** Polls /api/chat/runs: fast while something is running, slowly otherwise. */
export function useRuns(token?: string) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef(true);

  const refresh = useCallback(async (): Promise<RunSummary[]> => {
    try {
      const r = await fetch("/api/chat/runs", { headers: token ? { authorization: `Bearer ${token}` } : undefined, cache: "no-store" });
      if (!r.ok) return [];
      const d = (await r.json()) as { runs: RunSummary[] };
      if (live.current) setRuns(d.runs);
      return d.runs;
    } catch { return []; }
  }, [token]);

  useEffect(() => {
    live.current = true;
    const loop = async () => {
      const rs = await refresh();
      if (!live.current) return;
      const busy = rs.some((r) => r.status === "running");
      timer.current = setTimeout(loop, busy ? 2500 : 12_000);
    };
    void loop();
    return () => { live.current = false; if (timer.current) clearTimeout(timer.current); };
  }, [refresh]);

  return { runs, refresh };
}

/** When you last looked at each thread (its `updated` time then): a thread that changed since is new to you. */
const LOOKED_KEY = "aos.threads.looked";
export function lookedAt(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(LOOKED_KEY) ?? "{}") as Record<string, number>; } catch { return {}; }
}
export function markLooked(id: string, at = Date.now()) {
  try {
    const m = lookedAt();
    m[id] = Math.max(m[id] ?? 0, at);
    const keep = Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 400);
    localStorage.setItem(LOOKED_KEY, JSON.stringify(Object.fromEntries(keep)));
    window.dispatchEvent(new Event("aos:looked"));
  } catch { /* not remembered */ }
}
