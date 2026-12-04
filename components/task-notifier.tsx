"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Layers, Loader2, X } from "lucide-react";
import { isWatched, markSeen, runKey, useRuns, type RunSummary } from "@/lib/run-watch";

type Toast = { key: string; run: RunSummary };

/**
 * Tells you when the assistant finishes a task you weren't watching, on any
 * page: a card in the corner, a desktop notification when the window is
 * minimized or behind another one, and a short spoken heads-up if replies
 * are read aloud. Off the Chat page it also shows what's still running.
 */
export function TaskNotifier({ token, agent }: { token: string; agent: string }) {
  const { runs } = useRuns(token);
  const path = usePathname();
  const router = useRouter();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const last = useRef<Map<string, RunSummary["status"]> | null>(null);

  useEffect(() => {
    const prev = last.current;
    last.current = new Map(runs.map((r) => [runKey(r), r.status]));
    if (!prev) return; // first look after the page loads: nothing "just" finished
    for (const r of runs) {
      const was = prev.get(runKey(r));
      if (was !== "running" || r.status === "running") continue;
      const watching = isWatched(r.thread_id) && document.visibilityState === "visible";
      if (watching || r.status === "stopped") continue;
      announce(r);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs]);

  function announce(r: RunSummary) {
    const key = runKey(r);
    setToasts((t) => [...t.filter((x) => x.key !== key), { key, run: r }].slice(-3));
    const ok = r.status === "done";
    const title = r.asks ? `${agent} needs you: ${r.title}` : ok ? `${agent} finished: ${r.title}` : `${agent} couldn't finish: ${r.title}`;
    try {
      if (document.visibilityState !== "visible" && "Notification" in window && Notification.permission === "granted") {
        const n = new Notification(title, { body: (ok ? r.preview : r.error) ?? "", tag: key });
        n.onclick = () => { window.focus(); open(r); n.close(); };
      }
    } catch { /* notifications not supported */ }
    const where = r.project_name ? ` in ${r.project_name}` : "";
    speak(r.asks ? `Heads up, ${r.title}${where} needs you.` : ok ? `Heads up, I finished ${r.title}${where}.` : `Heads up, I couldn't finish ${r.title}${where}.`);
  }

  function speak(text: string) {
    try {
      if (localStorage.getItem("aos.chat.speak") === "0" || localStorage.getItem("aos.voice.enabled") === "0") return;
    } catch { /* default: speak */ }
    void fetch("/api/voice", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ text }),
    }).then(async (r) => {
      if (!r.ok) return;
      const url = URL.createObjectURL(await r.blob());
      const a = new Audio(url);
      a.onended = a.onerror = () => URL.revokeObjectURL(url);
      await a.play().catch(() => {});
    }).catch(() => {});
  }

  function go(r: RunSummary) {
    router.push(href(r));
  }

  /** A project's chat opens on the Projects page (in its project), any other in Chat. */
  function href(r: RunSummary) {
    return r.project
      ? `/projects?project=${encodeURIComponent(r.project)}&thread=${encodeURIComponent(r.thread_id)}`
      : `/chat?thread=${encodeURIComponent(r.thread_id)}`;
  }

  function open(r: RunSummary) {
    markSeen(runKey(r));
    setToasts((t) => t.filter((x) => x.key !== runKey(r)));
    if (path === "/chat" && !r.project) window.dispatchEvent(new CustomEvent("aos:open-thread", { detail: r.thread_id }));
    else if (path === "/projects" && r.project) window.dispatchEvent(new CustomEvent("aos:open-project-thread", { detail: { project: r.project, thread: r.thread_id } }));
    else go(r);
  }

  const working = runs.filter((r) => r.status === "running");
  const showPill = path !== "/chat" && path !== "/projects" && working.length > 0;
  if (!toasts.length && !showPill) return null;

  return (
    <div className="pointer-events-none fixed right-4 top-16 z-50 flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2">
      {toasts.map(({ key, run: r }) => (
        <div key={key} role="status" className="pointer-events-auto flex w-80 max-w-full items-start gap-2 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] p-3 shadow-lg">
          {r.status === "done" && !r.asks
            ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--status-ok))]" />
            : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--status-warn,var(--fg-dim)))]" />}
          <button type="button" onClick={() => open(r)} className="min-w-0 flex-1 text-left">
            <span className="block text-xs font-medium text-[hsl(var(--fg-primary))]">
              {r.asks ? `${agent} needs you in a thread` : r.status === "done" ? `${agent} finished a thread` : `${agent} couldn't finish a thread`}
            </span>
            <span className="block truncate text-xs text-[hsl(var(--fg-secondary,var(--fg-primary)))]">{r.project_name ? `${r.project_name} · ` : ""}{r.title}</span>
            <span className="mt-0.5 line-clamp-2 text-[11px] text-[hsl(var(--fg-dim))]">{(r.status === "done" ? r.preview : r.error) ?? "Open the chat to see it."}</span>
          </button>
          <button type="button" aria-label="Dismiss" onClick={() => setToasts((t) => t.filter((x) => x.key !== key))}
            className="rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      {showPill && (
        <button type="button" onClick={() => router.push(working.length === 1 ? href(working[0]) : working.every((r) => r.project) ? "/projects" : "/chat")}
          className="pointer-events-auto flex max-w-xs items-center gap-2 rounded-full border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] px-3 py-1.5 text-xs text-[hsl(var(--fg-primary))] shadow-md hover:border-[hsl(var(--accent-base))]"
          title={working.map((r) => r.title).join("\n")}>
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--accent-base))]" />
          <span className="truncate">
            {working.length === 1 ? `${agent} is working on “${working[0].title}”` : `${agent} is working on ${working.length} threads`}
          </span>
          <Layers className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))]" />
        </button>
      )}
    </div>
  );
}
