"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle, ArchiveRestore, ArrowUpRight, CheckCircle2, ChevronRight, CircleDot, FolderKanban, Hand, Loader2, Orbit, PanelLeftClose, Plus, Search, Sparkles, Square, Trash2, X,
} from "lucide-react";
import type { ChatSummary } from "@/lib/chats";
import { lookedAt, type RunSummary } from "@/lib/run-watch";
import { parseThreadFilter, threadMatches } from "@/lib/thread-filter";

/**
 * The left rail of the Chat page: Main on top (where you talk to the assistant
 * as your coordinator), then every thread grouped by where it stands, the way
 * a team lead reads a board: Working (what needs you first, then what's
 * running), Idle (finished, stopped or broken, not yet resolved) and Resolved.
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

/**
 * The three dividers in the list. Threads waiting on you sit at the top of
 * Working (with the hand icon); finished, stopped and failed ones are Idle
 * until you resolve them.
 */
type GroupKey = "working" | "idle" | "resolved";
const GROUPS: { key: GroupKey; label: string; has: (r: Row) => boolean }[] = [
  { key: "working", label: "Working", has: (r) => !r.resolved && (r.state === "working" || r.state === "needs_you") },
  { key: "idle", label: "Idle", has: (r) => !r.resolved && r.state !== "working" && r.state !== "needs_you" },
  { key: "resolved", label: "Resolved", has: (r) => !!r.resolved },
];
const FOLDED_KEY = "aos.threads.folded";
const FOLDED_DEFAULT: Record<GroupKey, boolean> = { working: false, idle: false, resolved: true };

/** When you last looked at each chat (lib/run-watch.ts), kept fresh. */
function useLooked(): Record<string, number> {
  const [looked, setLooked] = useState<Record<string, number>>({});
  useEffect(() => {
    const on = () => setLooked(lookedAt());
    on();
    window.addEventListener("aos:looked", on);
    return () => window.removeEventListener("aos:looked", on);
  }, []);
  return looked;
}

/** Merge saved threads with what's running right now into one list of rows. */
export function useRows(threads: ChatSummary[], runs: RunSummary[], mainId: string | null): Row[] {
  const looked = useLooked();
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

/** Each project's saved chats as rows (newest first), with what's running now. */
export function useProjectRows(chats: Record<string, ChatSummary[]>, runs: RunSummary[]): Record<string, Row[]> {
  const looked = useLooked();
  return useMemo(() => {
    const live = new Map<string, RunSummary>();
    for (const r of runs) if (!live.has(r.thread_id)) live.set(r.thread_id, r);
    const out: Record<string, Row[]> = {};
    for (const [p, list] of Object.entries(chats)) out[p] = list.map((t) => rowOf(t, live.get(t.id), looked[t.id]));
    return out;
  }, [chats, runs, looked]);
}

/** A project's accent colour (its hue from lib/projects.ts). */
export const projectDot = (hue: number) => `hsl(${hue} 70% 55%)`;

export type ProjectItem = { id: string; name: string; hue: number; chats: number; last_active: number };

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

export function ThreadList({ rows, current, mainId, mainUnread, agent, mobile, onOpen, onNew, onHide, onResolve, onDelete, onStop,
  projects = [], projectRows = {}, currentProject = null, onLoadProject, onNewInProject }: {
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
  /** The user's projects: each one's chats open right here, in Chat. */
  projects?: ProjectItem[];
  /** Each loaded project's chats. */
  projectRows?: Record<string, Row[]>;
  /** The project of the chat on screen (or of the new chat being started). */
  currentProject?: string | null;
  onLoadProject?: (id: string) => void;
  onNewInProject?: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [showAllIdle, setShowAllIdle] = useState(false);
  // Which dividers are folded; remembered on this device.
  const [folded, setFolded] = useState<Record<GroupKey, boolean>>(FOLDED_DEFAULT);
  useEffect(() => {
    try { setFolded({ ...FOLDED_DEFAULT, ...(JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "{}") as Partial<Record<GroupKey, boolean>>) }); } catch { /* defaults */ }
  }, []);
  const fold = (k: GroupKey) => setFolded((f) => {
    const next = { ...f, [k]: !f[k] };
    try { localStorage.setItem(FOLDED_KEY, JSON.stringify(next)); } catch { /* not remembered */ }
    return next;
  });
  // Free text plus slash filters (/running /waiting /done /failed /idle /project), lib/thread-filter.ts.
  const filter = parseThreadFilter(q);
  const needle = filter.text;
  const match = (r: Row) => threadMatches(r, filter);
  const open = rows.filter((r) => !r.resolved && match(r));
  const counts = { needs: open.filter((r) => r.state === "needs_you").length, working: open.filter((r) => r.state === "working").length };
  const onMain = current === mainId || (!current && !!mainId && !currentProject);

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

      {projects.length > 0 && onLoadProject && onNewInProject && (
        <ProjectsSection projects={projects} rows={rows} chats={projectRows} current={current} currentProject={currentProject} needle={needle}
          onLoad={onLoadProject} onOpen={onOpen} onNewIn={onNewInProject} onResolve={onResolve} onDelete={onDelete} onStop={onStop} />
      )}

      <div className="mx-2 mt-2 flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-2 focus-within:border-[hsl(var(--accent-base)/0.6)]">
        <Search className="h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))]" />
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); } }}
          placeholder="Find, or /running /done /failed" aria-label="Find a thread (slash filters: /running /waiting /done /failed /stopped /idle /resolved /project)"
          title="Type words, or filter with /running /waiting /done /failed /stopped /idle /resolved /project"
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
          const list = rows.filter((r) => g.has(r) && match(r))
            // Threads waiting on you come first in Working; otherwise newest first.
            .sort((a, b) => Number(b.state === "needs_you") - Number(a.state === "needs_you") || b.updated - a.updated);
          if (!list.length) return null;
          const total = list.length;
          const isOpen = !folded[g.key] || filter.active; // a search opens every divider
          const shown = g.key === "idle" && !showAllIdle && !filter.active ? list.slice(0, 12) : list;
          return (
            <section key={g.key} className="mt-3" aria-label={g.label}>
              <button type="button" onClick={() => fold(g.key)} aria-expanded={isOpen}
                className="flex w-full items-center gap-1 rounded-md px-2 pb-1 text-left text-[11.5px] font-semibold text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]">
                <span>{g.label}</span>
                <span className="font-normal text-[hsl(var(--fg-dim))]">· {total}</span>
                <ChevronRight className={`h-3 w-3 text-[hsl(var(--fg-dim))] transition-transform ${isOpen ? "rotate-90" : ""}`} />
              </button>
              {isOpen && (
                <>
                  <ul className={`space-y-px ${g.key === "resolved" ? "opacity-80" : ""}`}>
                    {shown.map((r) => (
                      <ThreadRow key={r.id} r={r} active={r.id === current} onOpen={onOpen} onResolve={onResolve} onDelete={onDelete} onStop={onStop} />
                    ))}
                  </ul>
                  {total > shown.length && (
                    <button type="button" onClick={() => setShowAllIdle(true)} className="mt-1 w-full rounded-md px-2 py-1 text-left text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--bg-elevated))] hover:text-[hsl(var(--fg-primary))]">
                      Show {total - shown.length} more
                    </button>
                  )}
                </>
              )}
            </section>
          );
        })}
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
            <button type="button" onClick={() => onResolve(r.id, !r.resolved)} title={r.resolved ? "Move back to Idle" : "Mark resolved"} aria-label={r.resolved ? `Move ${r.title} back to Idle` : `Mark ${r.title} resolved`}
              className="rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
              {r.resolved ? <ArchiveRestore className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            </button>
            <button type="button" onClick={() => onDelete(r.id)} title="Delete thread" aria-label={`Delete ${r.title}`}
              className="rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--status-err))]"><Trash2 className="h-3.5 w-3.5" /></button>
          </>
        )}
      </span>
    </li>
  );
}

const PROJECTS_KEY = "aos.threads.projects";

/**
 * Projects in the rail, under Main: each one unfolds to its chats, which open
 * right here in Chat (they keep the project's brief, folder and memory). The
 * project on screen is always unfolded, so it's clear where you are.
 */
function ProjectsSection({ projects, rows, chats, current, currentProject, needle, onLoad, onOpen, onNewIn, onResolve, onDelete, onStop }: {
  projects: ProjectItem[]; rows: Row[]; chats: Record<string, Row[]>; current: string | null; currentProject: string | null; needle: string;
  onLoad: (id: string) => void;
  onOpen: (row: { id: string; project?: string }) => void;
  onNewIn: (id: string) => void;
  onResolve: (id: string, resolved: boolean) => void;
  onDelete: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const [folded, setFolded] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [all, setAll] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? "{}") as { folded?: boolean; open?: Record<string, boolean> };
      setFolded(!!s.folded);
      setOpen(s.open ?? {});
    } catch { /* defaults */ }
  }, []);
  const remember = (f: boolean, o: Record<string, boolean>) => { try { localStorage.setItem(PROJECTS_KEY, JSON.stringify({ folded: f, open: o })); } catch { /* not remembered */ } };
  const toggle = (id: string) => setOpen((o) => { const next = { ...o, [id]: !o[id] }; remember(folded, next); return next; });
  const fold = () => setFolded((f) => { remember(!f, open); return !f; });

  // Unfolded projects (and every project while you search) load their chats.
  const shown = (id: string) => !!open[id] || id === currentProject || !!needle;
  const want = projects.filter((p) => shown(p.id)).map((p) => p.id).join();
  useEffect(() => { for (const id of want.split(",")) if (id) onLoad(id); }, [want]); // eslint-disable-line react-hooks/exhaustive-deps

  const hit = (r: Row) => !needle || r.title.toLowerCase().includes(needle) || (r.sub ?? "").toLowerCase().includes(needle);
  const list = projects.filter((p) => !needle || p.name.toLowerCase().includes(needle) || (chats[p.id] ?? []).some(hit));
  if (!list.length) return null;
  const isOpen = !folded || !!needle || !!currentProject;

  return (
    <section className="mt-2 px-2" aria-label="Projects">
      <button type="button" onClick={fold} aria-expanded={isOpen}
        className="flex w-full items-center gap-1 rounded-md px-2 pb-1 text-left text-[11.5px] font-semibold text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]">
        <span>Projects</span>
        <span className="font-normal text-[hsl(var(--fg-dim))]">· {projects.length}</span>
        <ChevronRight className={`h-3 w-3 text-[hsl(var(--fg-dim))] transition-transform ${isOpen ? "rotate-90" : ""}`} />
      </button>
      {isOpen && (
        <ul className="max-h-[40vh] space-y-px overflow-y-auto">
          {list.map((p) => {
            const mine = chats[p.id];
            const live = rows.filter((r) => r.project === p.id);
            const merged = [...(mine ?? [])];
            for (const r of live) if (!merged.some((m) => m.id === r.id)) merged.unshift(r);
            const working = merged.filter((r) => r.state === "working").length;
            const needs = merged.filter((r) => r.state === "needs_you").length;
            const unfolded = shown(p.id);
            const here = p.id === currentProject;
            const visible = merged.filter(hit);
            const cut = all[p.id] || needle ? visible : visible.slice(0, 5);
            return (
              <li key={p.id}>
                <div className={`group relative flex items-center rounded-md ${here ? "bg-[hsl(var(--accent-base)/0.06)]" : "hover:bg-[hsl(var(--bg-elevated))]"}`}>
                  <button type="button" onClick={() => toggle(p.id)} aria-expanded={unfolded} title={here ? `${p.name}: the chat on screen is in this project` : p.name}
                    className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left">
                    <ChevronRight className={`h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))] transition-transform ${unfolded ? "rotate-90" : ""}`} />
                    <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: projectDot(p.hue) }} />
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-xs ${here ? "font-semibold text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))]"}`}>{p.name}</span>
                      <span className="block truncate text-[10px] text-[hsl(var(--fg-dim))]">
                        {needs ? <span className="text-amber-400">{needs} need{needs === 1 ? "s" : ""} you</span> : null}
                        {needs && working ? " · " : null}
                        {working ? `${working} working` : null}
                        {!needs && !working ? (() => {
                          // The loaded list is fresher than the project summary (which refreshes on a timer).
                          const n = Math.max(p.chats, mine?.length ?? 0);
                          const last = Math.max(p.last_active, ...(mine ?? []).map((r) => r.updated));
                          return n ? `${n} chat${n === 1 ? "" : "s"} · ${ago(last)}` : "No chats yet";
                        })() : null}
                      </span>
                    </span>
                  </button>
                  <button type="button" onClick={() => onNewIn(p.id)} title={`New chat in ${p.name}`} aria-label={`New chat in ${p.name}`}
                    className="mr-1 rounded p-1 text-[hsl(var(--fg-dim))] opacity-0 hover:text-[hsl(var(--fg-primary))] focus:opacity-100 group-hover:opacity-100">
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
                {unfolded && (
                  <div className="mb-1 ml-[13px] border-l border-[hsl(var(--border-default))] pl-1">
                    {mine === undefined && !live.length ? (
                      <p className="flex items-center gap-1 px-2 py-1 text-[10.5px] text-[hsl(var(--fg-dim))]"><Loader2 className="h-3 w-3 animate-spin" /> Loading chats</p>
                    ) : !cut.length ? (
                      <button type="button" onClick={() => onNewIn(p.id)} className="w-full rounded-md px-2 py-1 text-left text-[10.5px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--bg-elevated))] hover:text-[hsl(var(--fg-primary))]">
                        {needle ? "No matching chats" : "No chats yet. Start one"}
                      </button>
                    ) : (
                      <ul className="space-y-px">
                        {cut.map((r) => <ThreadRow key={r.id} r={{ ...r, projectName: undefined }} active={r.id === current} onOpen={onOpen} onResolve={onResolve} onDelete={onDelete} onStop={onStop} />)}
                      </ul>
                    )}
                    <span className="flex items-center gap-2 px-2 pt-0.5 text-[10.5px]">
                      {visible.length > cut.length && (
                        <button type="button" onClick={() => setAll((a) => ({ ...a, [p.id]: true }))} className="text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
                          Show {visible.length - cut.length} more
                        </button>
                      )}
                      <a href={`/projects?project=${encodeURIComponent(p.id)}`} data-projects-page title={`Open ${p.name} on the Projects page`}
                        className="ml-auto flex items-center gap-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
                        Projects page <ArrowUpRight className="h-2.5 w-2.5" />
                      </a>
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
