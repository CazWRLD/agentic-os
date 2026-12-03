"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertCircle, ArrowUpRight, CheckCircle2, FolderKanban, Loader2, MessageSquare } from "lucide-react";
import type { RunSummary } from "@/lib/run-watch";

/**
 * Live references in chat text: a project or a task the assistant mentions
 * shows as a chip. Hover it (or focus it) and a card shows where that work
 * stands right now: what it's doing, its plan progress, how it ended, with a
 * button to open it. Written in replies as [Name](project:<id>) and
 * [Title](chat:<thread id>); plain mentions of a project's name are linked too
 * (see linkProjects).
 */

type ProjectRef = { id: string; name: string; hue: number; brief: string; folder: string; chats: number; last_active: number };
type Snapshot = { projects: ProjectRef[]; runs: RunSummary[]; at: number };

// One shared copy of projects and runs for every chip on the page.
const store: { token: string | null; snap: Snapshot; listeners: Set<() => void>; loading: Promise<void> | null } = {
  token: null, snap: { projects: [], runs: [], at: 0 }, listeners: new Set(), loading: null,
};

/** The page's API token (the Chat and Projects pages set it). */
export function setRefToken(token: string) {
  if (store.token === token) return;
  store.token = token;
  void refreshRefs(true);
}

export function refreshRefs(force = false): Promise<void> {
  if (!store.token) return Promise.resolve();
  if (!force && Date.now() - store.snap.at < 4000) return Promise.resolve();
  if (store.loading) return store.loading;
  const auth = { authorization: `Bearer ${store.token}` };
  store.loading = Promise.all([
    fetch("/api/projects", { headers: auth, cache: "no-store" }).then((r) => (r.ok ? r.json() : { projects: [] })).catch(() => ({ projects: [] })),
    fetch("/api/chat/runs", { headers: auth, cache: "no-store" }).then((r) => (r.ok ? r.json() : { runs: [] })).catch(() => ({ runs: [] })),
  ]).then(([p, r]) => {
    store.snap = { projects: (p as { projects: ProjectRef[] }).projects ?? [], runs: (r as { runs: RunSummary[] }).runs ?? [], at: Date.now() };
    store.listeners.forEach((fn) => fn());
  }).finally(() => { store.loading = null; });
  return store.loading;
}

export function useRefs(): Snapshot {
  return useSyncExternalStore(
    (fn) => { store.listeners.add(fn); return () => { store.listeners.delete(fn); }; },
    () => store.snap,
    () => store.snap,
  );
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Turn plain mentions of the user's project names into project chips, leaving
 * code, existing links and partial words alone.
 */
export function linkProjects(text: string, projects: { id: string; name: string }[]): string {
  const named = projects.filter((p) => p.name.trim().length >= 3).sort((a, b) => b.name.length - a.name.length);
  if (!named.length) return text;
  const re = new RegExp(`(\`[^\`\\n]*\`|\\[[^\\]\\n]*\\]\\([^)\\n]*\\)|\`\`\`[\\s\\S]*?\`\`\`)|(?<![\\w\\[])(${named.map((p) => esc(p.name)).join("|")})(?![\\w\\]])`, "gi");
  return text.replace(re, (m, skip: string | undefined, name: string | undefined) => {
    if (skip || !name) return m;
    const p = named.find((x) => x.name.toLowerCase() === name.toLowerCase());
    return p ? `[${name}](project:${p.id})` : m;
  });
}

export function isRefHref(href: string) {
  return /^(project|chat):[A-Za-z0-9]+$/.test(href);
}

const dot = (hue: number) => `hsl(${hue} 72% 58%)`;

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function RefChip({ href, children, plain }: { href: string; children: React.ReactNode; /** Small text instead of a chip (a reply's "from" label). */ plain?: boolean }) {
  const [kind, id] = href.split(":") as ["project" | "chat", string];
  const { projects, runs } = useRefs();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const anchor = useRef<HTMLAnchorElement | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { if (!store.snap.at) void refreshRefs(); }, []);
  // While the card is open, keep it live.
  useEffect(() => {
    if (!open) return;
    void refreshRefs(true);
    const t = setInterval(() => void refreshRefs(true), 2500);
    return () => clearInterval(t);
  }, [open]);

  const place = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect();
    if (!a) return;
    const w = 300;
    const above = a.bottom + 190 > window.innerHeight && a.top > 200;
    setPos({ left: Math.max(8, Math.min(a.left, window.innerWidth - w - 8)), top: above ? a.top - 6 : a.bottom + 6, above });
  }, []);
  useLayoutEffect(() => { if (open) place(); }, [open, place]);

  const show = () => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(true), 180); };
  const hide = () => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(false), 160); };

  const project = kind === "project" ? projects.find((p) => p.id === id) : undefined;
  const chatRuns = runs.filter((r) => r.thread_id === id);
  const chatRun = chatRuns[0];
  const owner = project ?? (chatRun?.project ? projects.find((p) => p.id === chatRun.project) : undefined);
  const mine = project ? runs.filter((r) => r.project === project.id) : chatRuns;
  const working = mine.filter((r) => r.status === "running");
  const lead = working[0];
  const lastDone = mine.find((r) => r.status !== "running");
  const target = kind === "project"
    ? `/projects?project=${encodeURIComponent(id)}${lead ? `&thread=${encodeURIComponent(lead.thread_id)}` : ""}`
    : chatRun?.project ? `/projects?project=${encodeURIComponent(chatRun.project)}&thread=${encodeURIComponent(id)}` : `/chat?thread=${encodeURIComponent(id)}`;
  const known = kind === "project" ? !!project : true;
  const hue = owner?.hue ?? 260;

  const state = lead ? "working" : lastDone ? lastDone.status : "idle";
  const Icon = state === "working" ? Loader2 : state === "done" ? CheckCircle2 : state === "idle" ? (kind === "project" ? FolderKanban : MessageSquare) : AlertCircle;

  return (
    <>
      <a ref={anchor} href={target}
        onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}
        className={plain
          ? "inline-flex min-w-0 max-w-full items-center gap-1.5 text-[11px] font-medium text-[hsl(var(--fg-secondary))] no-underline hover:text-[hsl(var(--fg-primary))] hover:underline"
          : "inline-flex items-center whitespace-nowrap rounded-md align-baseline bg-[hsl(var(--bg-elevated))] px-1.5 py-[1px] font-medium text-[hsl(var(--fg-primary))] no-underline ring-1 ring-[hsl(var(--border-default))] transition-shadow [box-decoration-break:clone] hover:ring-[hsl(var(--accent-base)/0.6)] focus-visible:outline-none focus-visible:ring-[hsl(var(--accent-base))]"}
        aria-describedby={open ? `ref-${id}` : undefined}>
        <span className={plain ? "inline-block h-1.5 w-1.5 shrink-0 rounded-full" : "mr-1.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full"} style={{ background: dot(hue), boxShadow: lead ? `0 0 0 2px ${dot(hue)}55` : undefined }} />
        {plain ? <span className="truncate">{children}</span> : children}
        {lead && <Loader2 className="ml-1 h-3 w-3 shrink-0 animate-spin text-[hsl(var(--accent-base))]" aria-label="working" />}
      </a>
      {open && pos && (
        <div ref={card} id={`ref-${id}`} role="tooltip" onMouseEnter={show} onMouseLeave={hide}
          style={{ position: "fixed", left: pos.left, top: pos.top, transform: pos.above ? "translateY(-100%)" : undefined, width: 300 }}
          className="z-[60] rounded-xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] p-3 text-left text-xs shadow-2xl">
          {!known ? (
            <p className="text-[hsl(var(--fg-dim))]">That project isn&apos;t here any more.</p>
          ) : (
            <>
              <div className="flex items-start gap-2">
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${state === "working" ? "animate-spin text-[hsl(var(--accent-base))]" : state === "done" ? "text-[hsl(var(--status-ok))]" : state === "idle" ? "" : "text-[hsl(var(--status-warn,var(--fg-dim)))]"}`}
                  style={state === "idle" ? { color: dot(hue) } : undefined} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-[hsl(var(--fg-primary))]">{project?.name ?? chatRun?.title ?? children}</p>
                  {kind === "chat" && owner && <p className="truncate text-[10px] text-[hsl(var(--fg-dim))]">in {owner.name}</p>}
                  <p className="mt-1 text-[hsl(var(--fg-secondary))]">
                    {lead
                      ? <>{working.length > 1 ? `${working.length} tasks running · ` : ""}{lead.plan ? `Step ${Math.min(lead.plan.done + 1, lead.plan.total)} of ${lead.plan.total}: ` : ""}{lead.doing ?? "Working"}</>
                      : lastDone
                        ? lastDone.status === "done" ? <span className="line-clamp-3">{lastDone.asks && <span className="mr-1 font-medium text-amber-400">Waiting on you.</span>}{lastDone.preview ?? "Finished."}</span>
                          : lastDone.status === "stopped" ? "Stopped before it finished." : <span className="line-clamp-2">Didn&apos;t finish{lastDone.error ? `: ${lastDone.error.replace(/^[^\p{L}]+/u, "").split("\n")[0]}` : "."}</span>
                        : project ? (project.brief ? <span className="line-clamp-2">{project.brief}</span> : project.chats ? `${project.chats} chats · last active ${ago(project.last_active)}` : "Not started yet.")
                          : "Nothing running in this chat."}
                  </p>
                  {lead?.plan && (
                    <span className="mt-2 block h-1 overflow-hidden rounded-full bg-[hsl(var(--border-default))]">
                      <span className="block h-full transition-all" style={{ width: `${(lead.plan.done / Math.max(1, lead.plan.total)) * 100}%`, background: dot(hue) }} />
                    </span>
                  )}
                  {project && !lead && lastDone && (
                    <p className="mt-1 truncate text-[10px] text-[hsl(var(--fg-dim))]">{lastDone.title} · {lastDone.ended ? ago(lastDone.ended) : ""}</p>
                  )}
                </div>
              </div>
              <a href={target}
                className="mt-2.5 inline-flex items-center gap-1 rounded-md bg-[hsl(var(--border-default))]/60 px-2 py-1 text-[11px] font-medium text-[hsl(var(--fg-primary))] no-underline hover:bg-[hsl(var(--accent-base)/0.2)]">
                {kind === "project" ? "View project" : "View chat"} <ArrowUpRight className="h-3 w-3" />
              </a>
            </>
          )}
        </div>
      )}
    </>
  );
}

/** The label over a report a project chat sent to the lead chat: ⤷ Project · chat title, with the live card on hover. */
export function FromLabel({ from }: { from: { project: string; thread: string; title: string; asks?: boolean } }) {
  const { projects } = useRefs();
  const name = projects.find((p) => p.id === from.project)?.name;
  return (
    <div className="-mb-1 flex min-w-0 items-center gap-1 text-[hsl(var(--fg-dim))]">
      <svg aria-hidden viewBox="0 0 16 12" className="h-3 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M2 11 C2 5 4 3 10 3" /><path d="M8 1 L10.5 3 L8 5" />
      </svg>
      <RefChip href={`chat:${from.thread}`} plain>{name ? `${name} · ${from.title}` : from.title}</RefChip>
      {from.asks && <span className="shrink-0 rounded-full bg-amber-400/15 px-1.5 py-px text-[10px] font-medium text-amber-400">Waiting on you</span>}
    </div>
  );
}

function fieldOf(body: string, k: string): string | undefined {
  return new RegExp(`^\s*${k}\s*:\s*(.+)$`, "mi").exec(body)?.[1]?.trim();
}

/** A ```handoff block: the task the assistant gave a project, with live status once it's started. */
export function HandoffCard({ body }: { body: string }) {
  const { projects } = useRefs();
  const project = fieldOf(body, "project")?.replace(/^project:/, "");
  const chat = fieldOf(body, "chat");
  const task = body.replace(/^\s*(project|chat)\s*:.*$/gim, "").replace(/^\s*task\s*:\s*/im, "").trim();
  const p = projects.find((x) => x.id === project);
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-3 py-2.5 text-xs"
      style={p ? { borderLeft: `3px solid ${dot(p.hue)}` } : undefined}>
      <FolderKanban className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))]" />
      <div className="min-w-0 flex-1">
        <p className="text-[hsl(var(--fg-dim))]">
          {chat ? "Handed to " : "Handing to "}
          {p ? <RefChip href={`project:${p.id}`}>{p.name}</RefChip> : <span className="font-medium text-[hsl(var(--fg-secondary))]">{project ? "a project" : "…"}</span>}
        </p>
        {task && <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[hsl(var(--fg-secondary))]">{task}</p>}
      </div>
      {chat && <span className="shrink-0"><RefChip href={`chat:${chat}`}>Follow</RefChip></span>}
    </div>
  );
}

/** Above the composer in a general chat: the project tasks running right now, as live chips. */
export function WorkingStrip() {
  const { projects, runs } = useRefs();
  useEffect(() => {
    const t = setInterval(() => void refreshRefs(true), 5000);
    return () => clearInterval(t);
  }, []);
  const working = runs.filter((r) => r.status === "running" && r.project && projects.some((p) => p.id === r.project));
  if (!working.length) return null;
  return (
    <div className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[11px] text-[hsl(var(--fg-dim))]" aria-live="polite">
      <Loader2 className="h-3 w-3 animate-spin text-[hsl(var(--accent-base))]" />
      <span>Projects working:</span>
      {working.slice(0, 4).map((r) => {
        const p = projects.find((x) => x.id === r.project)!;
        return (
          <RefChip key={r.thread_id} href={`chat:${r.thread_id}`}>
            {p.name}{r.plan ? ` · ${r.plan.done}/${r.plan.total}` : ""}
          </RefChip>
        );
      })}
      {working.length > 4 && <span>+{working.length - 4} more</span>}
    </div>
  );
}
