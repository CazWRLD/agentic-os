"use client";

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Layers, Loader2, Square } from "lucide-react";
import { markSeen, runKey, seenTasks, type RunSummary } from "@/lib/run-watch";

/**
 * What the assistant is working on, at the top of the chat list: chats with a
 * turn still running (including ones you left or moved to the background),
 * and ones that finished while you weren't looking.
 */
export function TasksPanel({ runs, agent, current, onOpen, onStop }: {
  runs: RunSummary[];
  agent: string;
  /** The chat whose turn you're watching right here. */
  current: string | null;
  onOpen: (threadId: string) => void;
  onStop: (threadId: string) => void;
}) {
  const [seen, setSeen] = useState<Set<string>>(new Set());
  useEffect(() => { setSeen(seenTasks()); }, [runs]);

  const working = runs.filter((r) => r.status === "running" && r.thread_id !== current);
  const finished = runs.filter((r) => r.status !== "running" && r.background && r.thread_id !== current && !seen.has(runKey(r)));
  if (!working.length && !finished.length) return null;

  const open = (r: RunSummary) => {
    if (r.status !== "running") { markSeen(runKey(r)); setSeen(seenTasks()); }
    onOpen(r.thread_id);
  };

  return (
    <section aria-label="Tasks" className="dense mx-2 mb-2 rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] p-1.5">
      <p className="flex items-center gap-1.5 px-1 pb-1 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">
        <Layers className="h-3 w-3" /> {working.length ? `${agent} is working on ${working.length}` : "Done while you were away"}
      </p>
      <ul className="space-y-0.5">
        {working.map((r) => (
          <li key={runKey(r)} className="group flex items-start gap-1.5 rounded-md px-1 py-1 hover:bg-[hsl(var(--bg-elevated))]">
            <button type="button" onClick={() => open(r)} className="flex min-w-0 flex-1 items-start gap-1.5 text-left" title={`Open “${r.title}”`}>
              <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-[hsl(var(--accent-base))]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-[hsl(var(--fg-primary))]">{r.title}</span>
                <span className="block truncate text-[10px] text-[hsl(var(--fg-dim))]">
                  {r.plan ? `${r.plan.done}/${r.plan.total} · ` : ""}{r.doing ?? "Working"}
                </span>
                {r.plan && (
                  <span className="mt-0.5 block h-0.5 overflow-hidden rounded-full bg-[hsl(var(--border-default))]">
                    <span className="block h-full bg-[hsl(var(--accent-base))] transition-all" style={{ width: `${(r.plan.done / Math.max(1, r.plan.total)) * 100}%` }} />
                  </span>
                )}
              </span>
            </button>
            <button type="button" onClick={() => onStop(r.thread_id)} title="Stop this task" aria-label={`Stop ${r.title}`}
              className="mt-0.5 rounded p-0.5 text-[hsl(var(--fg-dim))] opacity-0 hover:text-[hsl(var(--status-err))] group-hover:opacity-100 focus:opacity-100">
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          </li>
        ))}
        {finished.map((r) => (
          <li key={runKey(r)}>
            <button type="button" onClick={() => open(r)} className="flex w-full items-start gap-1.5 rounded-md px-1 py-1 text-left hover:bg-[hsl(var(--bg-elevated))]">
              {r.status === "done"
                ? <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-[hsl(var(--status-ok))]" />
                : <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-[hsl(var(--status-warn,var(--fg-dim)))]" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-[hsl(var(--fg-primary))]">{r.title}</span>
                <span className="block truncate text-[10px] text-[hsl(var(--fg-dim))]">
                  {r.status === "done" ? r.preview ?? "Done" : r.status === "stopped" ? "Stopped" : r.error ?? "Didn't finish"}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
