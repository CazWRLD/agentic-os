"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle, Archive, ArchiveRestore, CheckCircle2, ChevronRight, CircleDot, FolderKanban, Hand, Loader2, Orbit, PanelLeftClose, Plus, Search, Sparkles, Square, Trash2, X,
} from "lucide-react";
import type { ChatSummary } from "@/lib/chats";
import { lookedAt, type RunSummary } from "@/lib/run-watch";

/**
 * The left rail of the Chat page: Main on top (where you talk to the assistant
 * as your coordinator), then every thread grouped by where it stands, the way
 * a team lead reads a board: what needs you first, then what's working, what
 * just finished, what broke, and what's done.
 */

export type Row = {
  id: string;
  title: string;
  updated: number;
  state: "needs_you" | "working" | "ready" | "failed" | "done" | "stopped" | "new";
  /** Line under the title: what it's doing, or how it ended. */
  sub?: string;
  plan?: { done: number; total: number };
  project?: string;
  projectName?: string;
  origin?: ChatSummary["origin"];
  resolved?: boolean;
  queued?: number;
};

const GROUPS: { key: Row["state"][]; label: string; tone: string }[] = [
  { key: ["needs_you"], label: "Needs you", tone: "text-amber-400" },
  { key: ["working"], label: "Working", tone: "text-[hsl(var(--accent-base))]" },
  { key: ["ready"], label: "Ready for you", tone: "text-[hsl(var(--status-ok))]" },
  { key: ["failed"], label: "Didn't finish", tone: "text-[hsl(var(--status-err))]" },
  { key: ["done", "stopped", "new"], label: "Done", tone: "text-[hsl(var(--fg-dim))]" },
];

/** Merge saved threads with what's running right now into one list of rows. */
export function useRows(threads: ChatSummary[], runs: RunSummary[], mainId: string | null): Row[] {
  const [looked, setLooked] = useState<Record<string, number>>({});
  useEffect(() => {
    const on = () => setLooked(lookedAt());
    on();
    window.addEventListener("aos:looked", on);
    return () => window.removeEventListener("aos:looked", on);
  }, []);
  return useMemo(() => {
    const rows: Row[] = [];
    const seen = new Set<string>();
    const live = new Map<string, RunSummary>();
    for (const r of runs) if (!live.has(r.thread_id)) live.set(r.thread_id, r); // newest first
    for (const t of threads) {
      if (t.id === mainId) continue;
      seen.add(t.id);
      rows.push(rowOf(t, live.get(t.id), looked[t.id]));
    }
    // Project tasks that are running or just finished show here too, with their project.
    for (const r of live.values()) {
      if (seen.has(r.thread_id) || r.thread_id === mainId || !r.project) continue;
      if (r.status !== "running" && !r.asks) continue;
      rows.push({
        id: r.thread_id, title: r.title, updated: r.ended ?? r.started, project: r.project, projectName: r.project_name,
        state: r.status === "running" ? (r.approval ? "needs_you" : "working") : "needs_you",
        sub: r.status === "running" ? r.doing : r.preview, plan: r.status === "running" ? r.plan : undefined,
      });
    }
    return rows;
  }, [threads, runs, mainId, looked]);
}

function rowOf(t: ChatSummary, r: RunSummary | undefined, looked: number | undefined): Row {
  const base = { id: t.id, title: r?.title ?? t.title, updated: Math.max(t.updated, r?.ended ?? 0), project: t.project, origin: t.origin, resolved: t.resolved };
  if (r?.status === "running") {
    return { ...base, state: r.approval ? "needs_you" : "working", sub: r.approval ? "Waiting for your OK on a command" : r.doing, plan: r.plan, queued: r.queued };
  }
  const fresh = !looked || looked < Math.max(t.updated, r?.ended ?? 0) - 1500;
  // The run just ended and the saved list hasn't caught up: go by the run.
  if (r && (t.state === "working" || (r.ended ?? 0) > t.updated)) {
    if (r.status === "error") return { ...base, state: "failed", sub: r.error?.split("\n")[0] ?? "Didn't finish" };
    if (r.status === "stopped") return { ...base, state: "stopped", sub: "Stopped" };
    if (r.asks) return { ...base, state: "needs_you", sub: r.preview };
    return { ...base, state: fresh && t.origin ? "ready" : "done", sub: r.preview };
  }
  if (t.state === "working") return { ...base, state: "working", sub: "Working" };
  if (t.state === "needs_you") return { ...base, state: "needs_you", sub: t.preview };
  if (t.state === "failed") return { ...base, state: "failed", sub: r?.error?.split("\n")[0] ?? t.preview ?? "Didn't finish" };
  if (t.state === "done" && fresh && t.origin) return { ...base, state: "ready", sub: t.preview };
  return { ...base, state: t.state === "stopped" ? "stopped" : t.state === "new" ? "new" : "done", sub: t.state === "stopped" ? "Stopped" : t.preview };
}

export function stateLabel(s: Row["state"]): string {
  return { needs_you: "Needs you", working: "Working", ready: "Ready", failed: "Didn't finish", done: "Done", stopped: "Stopped", new: "New" }[s];
}

export function StateIcon({ state, className = "h-3.5 w-3.5" }: { state: Row["state"]; className?: string }) {
  if (state === "working") return <Loader2 className={`${className} shrink-0 animate-spin text-[hsl(var(--accent-base))]`} aria-label="Working" />;
  if (state === "needs_you") return <Hand className={`${className} shrink-0 text-amber-400`} aria-label="Needs you" />;
  if (state === "ready") return <CircleDot className={`${className} shrink-0 text-[hsl(var(--status-ok))]`} aria-label="Ready for you" />;
  if (state === "failed") return <AlertCircle className={`${className} shrink-0 text-[hsl(var(--status-err))]`} aria-label="Didn't finish" />;
  if (state === "stopped") return <Square className={`${className} shrink-0 scale-75 text-[hsl(var(--fg-dim))]`} aria-label="Stopped" />;
  return <CheckCircle2 className={`${className} shrink-0 text-[hsl(var(--fg-dim))]`} aria-label="Done" />;
}

export function ThreadList({ rows, current, mainId, mainUnread, agent, mobile, onOpen, onNew, onHide, onResolve, onDelete, onStop }: {
  rows: Row[];
  current: string | null;
  mainId: string | null;
  /** Reports that landed in Main since you last looked. */
  mainUnread: number;
  agent: string;
  mobile: boolean;
  onOpen: (row: { id: string; project?: string }) => void;
  onNew: () => void;
  onHide: () => void;
  onResolve: (id: string, resolved: boolean) => void;
  onDelete: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [showAllDone, setShowAllDone] = useState(false);
  const [showPutAway, setShowPutAway] = useState(false);
  const needle = q.trim().toLowerCase();
  const match = (r: Row) => !needle || r.title.toLowerCase().includes(needle) || (r.sub ?? "").toLowerCase().includes(needle) || (r.projectName ?? "").toLowerCase().includes(needle);
  const open = rows.filter((r) => !r.resolved && match(r));
  const putAway = rows.filter((r) => r.resolved && match(r));
  const counts = { needs: open.filter((r) => r.state === "needs_you").length, working: open.filter((r) => r.state === "working").length };
  const onMain = current === mainId || (!current && !!mainId);

  return (
    <>
      <div className="flex items-center gap-1 p-2">
        <button type="button" onClick={onNew}
          className="flex flex-1 items-center gap-2 rounded-md bg-[hsl(var(--accent-base))] px-2.5 py-1.5 text-xs font-medium text-white shadow-sm transition-opacity hover:opacity-90">
          <Plus className="h-3.5 w-3.5" /> New thread
        </button>
        <button type="button" onClick={onHide} title="Hide threads" aria-label="Hide threads"
          className="rounded-md p-1.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><PanelLeftClose className="h-4 w-4" /></button>
      </div>

      {/* Main: the coordinator chat */}
      <div className="px-2">
        <button type="button" onClick={() => mainId && onOpen({ id: mainId })} aria-current={onMain ? "page" : undefined}
          className={`group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${onMain ? "bg-[hsl(var(--accent-base)/0.12)]" : "hover:bg-[hsl(var(--bg-elevated))]"}`}>
          <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[hsl(var(--accent-base))] to-[hsl(var(--accent-glow))] shadow-[0_4px_14px_-4px_hsl(var(--accent-base)/0.6)]">
            <Orbit className="h-3.5 w-3.5 text-white" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold text-[hsl(var(--fg-primary))]">Main</span>
            <span className="block truncate text-[10.5px] text-[hsl(var(--fg-dim))]">
              {counts.needs ? <span className="text-amber-400">{counts.needs} need{counts.needs === 1 ? "s" : ""} you</span> : null}
              {counts.needs && counts.working ? " · " : null}
              {counts.working ? `${counts.working} working` : null}
              {!counts.needs && !counts.working ? `${agent} coordinates your threads` : null}
            </span>
          </span>
          {mainUnread > 0 && !onMain && (
            <span className="grid h-4 min-w-4 place-items-center rounded-full bg-[hsl(var(--accent-base))] px-1 font-mono text-[9.5px] font-semibold text-white" aria-label={`${mainUnread} new reports`}>{mainUnread}</span>
          )}
        </button>
      </div>

      <div className="mx-2 mt-2 flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-2 focus-within:border-[hsl(var(--accent-base)/0.6)]">
        <Search className="h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))]" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a thread" aria-label="Find a thread"
          className="min-w-0 flex-1 bg-transparent py-1 text-xs outline-none placeholder:text-[hsl(var(--fg-dim))]" />
        {q && <button type="button" onClick={() => setQ("")} aria-label="Clear" className="text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-3 w-3" /></button>}
      </div>

      <nav aria-label="Threads" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-1">
        {rows.length === 0 && (
          <div className="mx-1 mt-3 rounded-lg border border-dashed border-[hsl(var(--border-default))] p-3 text-[11px] leading-relaxed text-[hsl(var(--fg-dim))]">
            <Sparkles className="mb-1 h-3.5 w-3.5 text-[hsl(var(--accent-base))]" />
            Ask for real work in Main and {agent} starts a thread for it. Threads run side by side and report back to Main.
          </div>
        )}
        {GROUPS.map((g) => {
          let list = open.filter((r) => g.key.includes(r.state)).sort((a, b) => b.updated - a.updated);
          if (!list.length) return null;
          const isDone = g.label === "Done";
          const total = list.length;
          if (isDone && !showAllDone && !needle) list = list.slice(0, 12);
          return (
            <section key={g.label} className="mt-2.5" aria-label={g.label}>
              <p className={`flex items-center gap-1.5 px-2 pb-1 font-mono text-[9.5px] uppercase tracking-[0.16em] ${g.tone}`}>
                {g.label}<span className="text-[hsl(var(--fg-dim))]">{total}</span>
              </p>
              <ul className="space-y-px">
                {list.map((r) => (
                  <ThreadRow key={r.id} r={r} active={r.id === current} onOpen={onOpen} onResolve={onResolve} onDelete={onDelete} onStop={onStop} />
                ))}
              </ul>
              {isDone && total > list.length && (
                <button type="button" onClick={() => setShowAllDone(true)} className="mt-1 w-full rounded-md px-2 py-1 text-left text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--bg-elevated))] hover:text-[hsl(var(--fg-primary))]">
                  Show {total - list.length} more
                </button>
              )}
            </section>
          );
        })}
        {putAway.length > 0 && (
          <section className="mt-3" aria-label="Put away">
            <button type="button" onClick={() => setShowPutAway((s) => !s)} aria-expanded={showPutAway || !!needle}
              className="flex w-full items-center gap-1 px-2 pb-1 font-mono text-[9.5px] uppercase tracking-[0.16em] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
              <ChevronRight className={`h-3 w-3 transition-transform ${showPutAway || needle ? "rotate-90" : ""}`} /> Put away <span>{putAway.length}</span>
            </button>
            {(showPutAway || !!needle) && (
              <ul className="space-y-px opacity-80">
                {putAway.sort((a, b) => b.updated - a.updated).map((r) => (
                  <ThreadRow key={r.id} r={r} active={r.id === current} onOpen={onOpen} onResolve={onResolve} onDelete={onDelete} onStop={onStop} />
                ))}
              </ul>
            )}
          </section>
        )}
      </nav>
      {mobile && <span className="sr-only">Tap a thread to open it.</span>}
    </>
  );
}

function ThreadRow({ r, active, onOpen, onResolve, onDelete, onStop }: {
  r: Row; active: boolean;
  onOpen: (row: { id: string; project?: string }) => void;
  onResolve: (id: string, resolved: boolean) => void;
  onDelete: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const working = r.state === "working";
  return (
    <li className={`group relative flex items-start rounded-md ${active ? "bg-[hsl(var(--accent-base)/0.10)]" : "hover:bg-[hsl(var(--bg-elevated))]"}`}>
      {active && <span aria-hidden className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-[hsl(var(--accent-base))]" />}
      <button type="button" onClick={() => onOpen({ id: r.id, project: r.project })} title={r.title}
        className="flex min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-left">
        <span className="mt-[1px]"><StateIcon state={r.state} /></span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-xs ${r.state === "ready" || r.state === "needs_you" ? "font-semibold text-[hsl(var(--fg-primary))]" : active ? "text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))]"}`}>
            {r.title}
          </span>
          <span className="flex items-center gap-1 text-[10px] text-[hsl(var(--fg-dim))]">
            {r.projectName && <><FolderKanban className="h-2.5 w-2.5 shrink-0" /><span className="shrink-0">{r.projectName}</span><span>·</span></>}
            {working && r.plan && <span className="shrink-0 font-mono">{Math.min(r.plan.done + 1, r.plan.total)}/{r.plan.total}</span>}
            {working && r.plan && <span>·</span>}
            <span className="truncate">{r.sub ?? (working ? "Working" : ago(r.updated))}</span>
            {r.queued ? <span className="shrink-0 rounded bg-[hsl(var(--border-default))] px-1 font-mono text-[9px]">+{r.queued} queued</span> : null}
          </span>
          {working && r.plan && (
            <span className="mt-1 block h-0.5 overflow-hidden rounded-full bg-[hsl(var(--border-default))]">
              <span className="block h-full rounded-full bg-[hsl(var(--accent-base))] transition-all duration-500" style={{ width: `${(r.plan.done / Math.max(1, r.plan.total)) * 100}%` }} />
            </span>
          )}
        </span>
        {!working && <span className="ml-1 mt-px shrink-0 font-mono text-[9.5px] text-[hsl(var(--fg-dim))] group-hover:hidden">{ago(r.updated)}</span>}
      </button>
      <span className="absolute right-1 top-1 hidden items-center gap-0.5 rounded-md bg-[hsl(var(--bg-elevated))] group-focus-within:flex group-hover:flex">
        {working ? (
          <button type="button" onClick={() => onStop(r.id)} title="Stop this thread" aria-label={`Stop ${r.title}`}
            className="rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--status-err))]"><Square className="h-3 w-3 fill-current" /></button>
        ) : !r.project && (
          <>
            <button type="button" onClick={() => onResolve(r.id, !r.resolved)} title={r.resolved ? "Bring back" : "Put away"} aria-label={r.resolved ? `Bring back ${r.title}` : `Put away ${r.title}`}
              className="rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
              {r.resolved ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
            </button>
            <button type="button" onClick={() => onDelete(r.id)} title="Delete thread" aria-label={`Delete ${r.title}`}
              className="rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--status-err))]"><Trash2 className="h-3.5 w-3.5" /></button>
          </>
        )}
      </span>
    </li>
  );
}

export function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
