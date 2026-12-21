"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowUp, CheckCircle2, ChevronDown, Columns2, Copy, FolderKanban, FolderOpen, Layers, Loader2, MessageSquare,
  NotebookPen, PanelLeftClose, PanelLeftOpen, Plus, Square, Trash2, X,
} from "lucide-react";
import { AssistantBlock, UserBubble, ago } from "@/components/chat/chat-app";
import { setTurnMetaToken } from "@/components/chat/turn-meta";
import { setRefToken } from "@/components/chat/ref-chip";
import { askNotify, markSeen, runKey, runWatch, seenTasks, useRuns, type RunSummary } from "@/lib/run-watch";
import type { ChatStep, ChatSummary, ChatThread, ChatTurn } from "@/lib/chats";
import type { Project, ProjectWithMemory } from "@/lib/projects";

/**
 * The Projects page: the assistant on two or three projects at once.
 *
 * Each project is its own workspace (chats, working folder, memory) and they
 * run in parallel on the server (lib/chat-runs.ts), so a turn in one project
 * keeps going while you talk to another. The list on the left shows what each
 * one is doing; open up to three side by side.
 */

type ProjectRow = Project & { chats: number; last_active: number };
type Pane = { key: string; project: string; thread: string | null };
type AssistantTurn = Extract<ChatTurn, { role: "assistant" }>;
type Event =
  | { type: "thread"; id: string; title: string }
  | { type: "start"; run_id: string }
  | { type: "text"; text: string }
  | { type: "step"; index: number; tool: string; input?: string; call_id?: string }
  | { type: "step_done"; index: number; output?: string; error?: boolean }
  | { type: "done"; usage?: { input_tokens: number; output_tokens: number } }
  | { type: "stopped" }
  | { type: "error"; message: string };
type Ctl = AbortController & { detached?: boolean };

const PANES_KEY = "aos.projects.panes";
const MAX_PANES = 3;
const dot = (hue: number) => `hsl(${hue} 72% 58%)`;
const tint = (hue: number, a: number) => `hsl(${hue} 72% 58% / ${a})`;
const paneKey = () => Math.random().toString(36).slice(2, 9);

export function ProjectsApp({ token, agent }: { token: string; agent: string }) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  useEffect(() => { setRefToken(token); setTurnMetaToken(token); }, [token]);
  const runs = useRuns(token);
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [home, setHome] = useState("");
  const [lead, setLead] = useState<string | null>(null);
  const [panes, setPanes] = useState<Pane[]>([]);
  const [focus, setFocus] = useState(0);
  const [showList, setShowList] = useState(true);
  const [creating, setCreating] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const ready = useRef(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/projects", { headers: auth, cache: "no-store" });
      if (!r.ok) return;
      const d = (await r.json()) as { projects: ProjectRow[]; home: string; lead: string | null };
      setProjects(d.projects);
      setLead(d.lead);
      setHome(d.home);
    } catch { /* keep what we have */ }
  }, [auth]);

  // A run starting or ending changes "last active" and the chat counts.
  const runState = runs.runs.map((r) => `${r.thread_id}:${r.status}`).join();
  useEffect(() => { void load(); }, [load, runState]);
  useEffect(() => { setSeen(seenTasks()); }, [runState]);

  // Panes: from the link (?project=&thread=), else where you left them.
  useEffect(() => {
    if (!projects || ready.current) return;
    ready.current = true;
    const ids = new Set(projects.map((p) => p.id));
    let saved: Pane[] = [];
    try { saved = (JSON.parse(localStorage.getItem(PANES_KEY) ?? "[]") as Pane[]).filter((p) => ids.has(p.project)).slice(0, MAX_PANES); } catch { /* none */ }
    const u = new URL(window.location.href);
    const want = u.searchParams.get("project");
    const thread = u.searchParams.get("thread");
    if (want && ids.has(want)) {
      const at = saved.findIndex((p) => p.project === want);
      if (at >= 0) { saved[at] = { ...saved[at], thread: thread ?? saved[at].thread }; setFocus(at); }
      else if (saved.length < MAX_PANES) { saved.push({ key: paneKey(), project: want, thread }); setFocus(saved.length - 1); }
      else { saved[0] = { key: paneKey(), project: want, thread }; setFocus(0); }
    } else if (!saved.length && projects.length) {
      saved = projects.slice(0, Math.min(2, projects.length)).map((p) => ({ key: paneKey(), project: p.id, thread: null }));
    }
    setPanes(saved);
  }, [projects]);

  useEffect(() => {
    if (!ready.current) return;
    try { localStorage.setItem(PANES_KEY, JSON.stringify(panes)); } catch { /* not remembered */ }
    // The notifier doesn't ping you about a chat that's open in a pane.
    runWatch.panes = new Set(panes.flatMap((p) => (p.thread ? [p.thread] : [])));
    const f = panes[Math.min(focus, panes.length - 1)];
    const u = new URL(window.location.href);
    if (f) { u.searchParams.set("project", f.project); if (f.thread) u.searchParams.set("thread", f.thread); else u.searchParams.delete("thread"); }
    else { u.searchParams.delete("project"); u.searchParams.delete("thread"); }
    window.history.replaceState(null, "", u);
  }, [panes, focus]);
  useEffect(() => () => { runWatch.panes = new Set(); }, []);

  /** Show a project: focus its pane if it's open, else put it beside the others (`beside`) or in the focused pane. */
  const open = useCallback((project: string, opts: { thread?: string | null; beside?: boolean } = {}) => {
    setPanes((ps) => {
      const at = ps.findIndex((p) => p.project === project);
      if (at >= 0) {
        setFocus(at);
        return opts.thread === undefined ? ps : ps.map((p, i) => (i === at ? { ...p, thread: opts.thread ?? null } : p));
      }
      const pane: Pane = { key: paneKey(), project, thread: opts.thread ?? null };
      if (!ps.length || (opts.beside && ps.length < MAX_PANES)) { setFocus(ps.length); return [...ps, pane]; }
      const f = Math.min(focus, ps.length - 1);
      return ps.map((p, i) => (i === f ? pane : p));
    });
  }, [focus]);
  const openRef = useRef(open);
  openRef.current = open;

  // "Open" on a finished-task card while you're on this page.
  useEffect(() => {
    const on = (e: globalThis.Event) => {
      const d = (e as CustomEvent<{ project: string; thread: string }>).detail;
      if (d?.project) openRef.current(d.project, { thread: d.thread });
    };
    window.addEventListener("aos:open-project-thread", on);
    return () => window.removeEventListener("aos:open-project-thread", on);
  }, []);

  // Alt+1..3 jumps between panes.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= panes.length) { e.preventDefault(); setFocus(n - 1); document.querySelector<HTMLTextAreaElement>(`[data-pane="${n - 1}"] textarea`)?.focus(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [panes.length]);

  const closePane = (i: number) => {
    setPanes((ps) => ps.filter((_, j) => j !== i));
    setFocus((f) => Math.max(0, f > i ? f - 1 : Math.min(f, panes.length - 2)));
  };

  const setLayout = (n: number) => {
    setPanes((ps) => {
      if (n <= ps.length) return ps.slice(0, n);
      const shown = new Set(ps.map((p) => p.project));
      const more = (projects ?? []).filter((p) => !shown.has(p.id)).slice(0, n - ps.length).map((p) => ({ key: paneKey(), project: p.id, thread: null }));
      return [...ps, ...more];
    });
    setFocus((f) => Math.min(f, n - 1));
  };

  const byId = useMemo(() => new Map((projects ?? []).map((p) => [p.id, p])), [projects]);
  const openThreads = new Set(panes.flatMap((p) => (p.thread ? [p.thread] : [])));
  const working = runs.runs.filter((r) => r.status === "running" && r.project && byId.has(r.project));
  const busyProjects = new Set(working.map((r) => r.project));
  const live = panes.filter((p) => byId.has(p.project));

  if (projects === null) {
    return <div className="flex h-[calc(100dvh-3.5rem)] items-center justify-center md:h-[calc(100dvh-3rem)]"><Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--fg-dim))]" /></div>;
  }

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-0 md:h-[calc(100dvh-3rem)]">
      {/* Project list: every project and what it's doing right now */}
      {showList && (
        <aside aria-label="Projects" className="hidden w-64 shrink-0 flex-col border-r border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] md:flex">
          <div className="flex items-center gap-1 p-2">
            <button type="button" onClick={() => setCreating(true)}
              className="flex flex-1 items-center gap-2 rounded-md bg-[hsl(var(--accent-base))] px-2.5 py-1.5 text-xs font-medium text-white shadow-sm hover:opacity-90">
              <Plus className="h-3.5 w-3.5" /> New project
            </button>
            <button type="button" onClick={() => setShowList(false)} title="Hide projects" aria-label="Hide projects"
              className="rounded-md p-1.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><PanelLeftClose className="h-4 w-4" /></button>
          </div>
          <p className="flex items-center gap-1.5 px-3 pb-1 pt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">
            <Layers className="h-3 w-3" />
            {busyProjects.size ? `${agent} is on ${busyProjects.size} of ${projects.length}` : `${projects.length} project${projects.length === 1 ? "" : "s"}`}
          </p>
          <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
            {projects.map((p) => {
              const mine = runs.runs.filter((r) => r.project === p.id);
              const now = mine.filter((r) => r.status === "running");
              const fresh = mine.find((r) => r.status !== "running" && !seen.has(runKey(r)) && !openThreads.has(r.thread_id));
              const paneAt = live.findIndex((x) => x.project === p.id);
              const lead = now[0];
              return (
                <div key={p.id} className={`group relative rounded-lg border ${paneAt >= 0 && paneAt === focus ? "border-[hsl(var(--accent-base)/0.45)] bg-[hsl(var(--accent-base)/0.08)]" : paneAt >= 0 ? "border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))]" : "border-transparent hover:bg-[hsl(var(--bg-elevated))]"}`}>
                  <button type="button" className="flex w-full items-start gap-2 px-2 py-1.5 text-left"
                    onClick={() => {
                      // Show what it's doing now, or what it just finished.
                      if (fresh && !lead) { markSeen(runKey(fresh)); setSeen(seenTasks()); }
                      const t = lead?.thread_id ?? fresh?.thread_id;
                      open(p.id, t ? { thread: t } : {});
                    }}>
                    <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: dot(p.hue), boxShadow: now.length ? `0 0 0 3px ${tint(p.hue, 0.25)}` : undefined }} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-[hsl(var(--fg-primary))]">{p.name}</span>
                        {paneAt >= 0 && <span className="shrink-0 font-mono text-[9px] text-[hsl(var(--fg-dim))]" title={`Open in pane ${paneAt + 1} (Alt+${paneAt + 1})`}>{paneAt + 1}</span>}
                      </span>
                      {lead ? (
                        <>
                          <span className="flex items-center gap-1 truncate text-[10px] text-[hsl(var(--accent-base))]">
                            <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                            <span className="truncate">{now.length > 1 ? `${now.length} tasks · ` : ""}{lead.plan ? `${lead.plan.done}/${lead.plan.total} · ` : ""}{lead.doing ?? "Working"}</span>
                          </span>
                          {lead.plan && (
                            <span className="mt-1 block h-0.5 overflow-hidden rounded-full bg-[hsl(var(--border-default))]">
                              <span className="block h-full transition-all" style={{ width: `${(lead.plan.done / Math.max(1, lead.plan.total)) * 100}%`, background: dot(p.hue) }} />
                            </span>
                          )}
                        </>
                      ) : fresh ? (
                        <span className={`flex items-center gap-1 truncate text-[10px] ${fresh.status === "done" && fresh.asks ? "text-amber-400" : fresh.status === "done" ? "text-[hsl(var(--status-ok))]" : "text-[hsl(var(--status-warn,var(--fg-dim)))]"}`}>
                          {fresh.status === "done" ? <CheckCircle2 className="h-2.5 w-2.5 shrink-0" /> : <AlertCircle className="h-2.5 w-2.5 shrink-0" />}
                          <span className="truncate">{fresh.status === "done" ? (fresh.asks ? "Waiting on you" : "Done") : fresh.status === "stopped" ? "Stopped" : "Didn't finish"}: {fresh.title}</span>
                        </span>
                      ) : (
                        <span className="block truncate text-[10px] text-[hsl(var(--fg-dim))]">
                          {p.chats ? `${p.chats} chat${p.chats === 1 ? "" : "s"} · ${ago(p.last_active)}` : "Not started"}
                        </span>
                      )}
                    </span>
                  </button>
                  {paneAt < 0 && live.length < MAX_PANES && live.length > 0 && (
                    <button type="button" onClick={() => open(p.id, { beside: true })} title="Open beside the others" aria-label={`Open ${p.name} beside the others`}
                      className="absolute right-1 top-1 rounded p-1 text-[hsl(var(--fg-dim))] opacity-0 hover:bg-[hsl(var(--border-default))]/50 hover:text-[hsl(var(--fg-primary))] group-hover:opacity-100 focus:opacity-100">
                      <Columns2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </nav>
          <a href={lead ? `/chat?thread=${encodeURIComponent(lead)}` : "/chat"} title="Every project reports here when it finishes a task, labelled with where it came from"
            className="m-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--bg-elevated))] hover:text-[hsl(var(--fg-primary))]">
            <MessageSquare className="h-3.5 w-3.5" /> {lead ? "Lead chat: project reports" : "General chat (no project)"}
          </a>
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Toolbar: layout and what's running */}
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[hsl(var(--border-default))] px-3 text-xs">
          {!showList && (
            <button type="button" onClick={() => setShowList(true)} title="Show projects" aria-label="Show projects"
              className="rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><PanelLeftOpen className="h-4 w-4" /></button>
          )}
          <FolderKanban className="h-4 w-4 text-[hsl(var(--accent-base))]" />
          <span className="font-medium">Projects</span>
          <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-dim))]">
            {working.length
              ? `· ${agent} is working in ${busyProjects.size} project${busyProjects.size === 1 ? "" : "s"} at once`
              : projects.length ? "· each project keeps its own chats, folder and memory" : ""}
          </span>
          {projects.length > 1 && (
            <div role="group" aria-label="Side by side" className="hidden items-center rounded-md border border-[hsl(var(--border-default))] p-0.5 lg:flex">
              {[1, 2, 3].map((n) => (
                <button key={n} type="button" onClick={() => setLayout(n)} aria-pressed={live.length === n} disabled={n > projects.length}
                  title={n === 1 ? "One project" : `${n} projects side by side`}
                  className={`flex h-6 items-center gap-0.5 rounded px-1.5 disabled:opacity-30 ${live.length === n ? "bg-[hsl(var(--accent-base)/0.15)] text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"}`}>
                  {Array.from({ length: n }).map((_, i) => <span key={i} className="h-3 w-1.5 rounded-[2px] border border-current" />)}
                </button>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setCreating(true)} className="rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 md:hidden" aria-label="New project"><Plus className="h-4 w-4" /></button>
        </div>

        {projects.length === 0 ? (
          <Welcome agent={agent} onCreate={() => setCreating(true)} />
        ) : live.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-[hsl(var(--fg-dim))]">Pick a project on the left to open it.</div>
        ) : (
          <div className="flex min-h-0 flex-1 divide-x divide-[hsl(var(--border-default))]">
            {live.map((pane, i) => (
              <ProjectPane key={pane.key} index={i} token={token} agent={agent} project={byId.get(pane.project)!}
                thread={pane.thread} runs={runs.runs} refreshRuns={runs.refresh}
                focused={i === focus} solo={live.length === 1}
                onFocus={() => setFocus(i)}
                onThread={(t) => setPanes((ps) => ps.map((p) => (p.key === pane.key ? { ...p, thread: t } : p)))}
                onClose={live.length > 1 ? () => closePane(i) : undefined}
                onDetails={() => setDetails(pane.project)} />
            ))}
          </div>
        )}
      </div>

      {creating && (
        <NewProject auth={auth} home={home} agent={agent} onClose={() => setCreating(false)}
          onCreated={(p) => { setCreating(false); void load().then(() => open(p.id, { beside: true })); }} />
      )}
      {details && (
        <ProjectDetails auth={auth} id={details} agent={agent} onClose={() => setDetails(null)}
          onChanged={() => void load()}
          onDeleted={() => { setPanes((ps) => ps.filter((p) => p.project !== details)); setDetails(null); void load(); }} />
      )}
    </div>
  );
}

// ---- one project pane ----------------------------------------------------------

function ProjectPane({ index, token, agent, project, thread, runs, refreshRuns, focused, solo, onFocus, onThread, onClose, onDetails }: {
  index: number; token: string; agent: string; project: ProjectRow; thread: string | null;
  runs: RunSummary[]; refreshRuns: () => Promise<RunSummary[]>;
  focused: boolean; solo: boolean;
  onFocus: () => void; onThread: (id: string | null) => void; onClose?: () => void; onDetails: () => void;
}) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const [threads, setThreads] = useState<ChatSummary[]>([]);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [copied, setCopied] = useState(false);
  const abort = useRef<Ctl | null>(null);
  const viewThread = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const box = useRef<HTMLTextAreaElement | null>(null);

  const loadThreads = useCallback(async () => {
    try {
      const r = await fetch(`/api/chat/threads?project=${encodeURIComponent(project.id)}`, { headers: auth });
      if (r.ok) setThreads(((await r.json()) as { threads: ChatSummary[] }).threads);
    } catch { /* keep */ }
  }, [auth, project.id]);
  const runState = runs.filter((r) => r.project === project.id).map((r) => r.status).join();
  useEffect(() => { void loadThreads(); }, [loadThreads, runState]);

  const apply = useCallback((ev: Event) => {
    setTurns((ts) => {
      const last = ts[ts.length - 1];
      if (!last || last.role !== "assistant") return ts;
      const parts = [...last.parts];
      const turn: AssistantTurn = { ...last, parts };
      const steps = () => parts.filter((p): p is { kind: "step"; step: ChatStep } => p.kind === "step");
      switch (ev.type) {
        case "text": {
          const tail = parts[parts.length - 1];
          if (tail?.kind === "text") parts[parts.length - 1] = { kind: "text", text: tail.text + ev.text };
          else parts.push({ kind: "text", text: ev.text });
          break;
        }
        case "step": parts.push({ kind: "step", step: { tool: ev.tool, input: ev.input, callId: ev.call_id, status: "running", started: Date.now() } }); break;
        case "step_done": {
          const s = steps()[ev.index];
          if (s) parts[parts.indexOf(s)] = { kind: "step", step: { ...s.step, status: "done", output: ev.output, error: ev.error, ended: s.step.ended ?? Date.now() } };
          break;
        }
        case "done": turn.status = "done"; turn.usage = ev.usage; break;
        case "stopped": turn.status = "stopped"; break;
        case "error": turn.status = "error"; turn.error = ev.message; break;
        default: return ts;
      }
      return [...ts.slice(0, -1), turn];
    });
  }, []);

  /** Follow a turn that runs on the server. Leaving only stops the watching. */
  const watchRun = useCallback(async (ctl: Ctl, start: () => Promise<Response>) => {
    setRunning(true);
    abort.current = ctl;
    try {
      const r = await start();
      if (!r.ok || !r.body) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `chat ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: Event;
          try { ev = JSON.parse(line) as Event; } catch { continue; }
          if (ev.type === "thread") {
            if (viewThread.current !== ev.id) { viewThread.current = ev.id; onThread(ev.id); void loadThreads(); }
          } else if (ev.type !== "start") apply(ev);
        }
      }
      setTurns((ts) => {
        const last = ts[ts.length - 1];
        return last?.role === "assistant" && last.status === "streaming" ? [...ts.slice(0, -1), { ...last, status: "done" }] : ts;
      });
    } catch (e) {
      if (ctl.detached) { /* left on purpose: it keeps running */ }
      else if (ctl.signal.aborted) apply({ type: "stopped" });
      else apply({ type: "error", message: e instanceof TypeError ? "Lost the connection to the Console. The work is still running; reopen this chat to catch up." : (e as Error).message });
    } finally {
      if (abort.current === ctl) { abort.current = null; setRunning(false); }
      void loadThreads();
      void refreshRuns();
    }
  }, [apply, loadThreads, onThread, refreshRuns]);

  const detach = useCallback(() => {
    const ctl = abort.current;
    if (!ctl) return;
    ctl.detached = true;
    abort.current = null;
    setRunning(false);
    ctl.abort();
  }, []);
  useEffect(() => () => detach(), [detach]);

  // Open the chat this pane points at (and catch up with it if it's still working).
  useEffect(() => {
    if (thread && thread === viewThread.current && abort.current) return; // the chat we just started
    detach();
    viewThread.current = thread;
    setError(null);
    setPicker(false);
    if (!thread) { setTurns([]); return; }
    let gone = false;
    void (async () => {
      try {
        const r = await fetch(`/api/chat/threads/${thread}`, { headers: auth });
        if (r.status === 404) { if (!gone) onThread(null); return; }
        if (!r.ok) throw new Error(`load ${r.status}`);
        const t = (await r.json()) as ChatThread;
        if (gone || viewThread.current !== thread) return;
        stick.current = true;
        setTurns(t.turns);
        const last = t.turns[t.turns.length - 1];
        if (last?.role === "assistant" && last.status === "streaming") {
          const ctl: Ctl = new AbortController();
          const res = await fetch(`/api/chat/runs/${thread}`, { headers: auth, signal: ctl.signal }).catch(() => null);
          if (!res || !res.ok || gone || viewThread.current !== thread) { res?.body?.cancel().catch(() => {}); return; }
          setTurns((ts) => {
            const l = ts[ts.length - 1];
            const fresh: AssistantTurn = { role: "assistant", parts: [], at: l?.at ?? Date.now(), status: "streaming" };
            return l?.role === "assistant" ? [...ts.slice(0, -1), fresh] : [...ts, fresh];
          });
          await watchRun(ctl, async () => res);
        }
      } catch (e) { if (!gone) setError((e as Error).message); }
    })();
    return () => { gone = true; };
  }, [thread, auth]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || running) return;
    setInput("");
    setError(null);
    setNotice(null);
    stick.current = true;
    const now = Date.now();
    setTurns((ts) => [...ts, { role: "user", content: text, at: now }, { role: "assistant", parts: [], at: now, status: "streaming" }]);
    const ctl: Ctl = new AbortController();
    await watchRun(ctl, () => fetch("/api/chat", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ text, thread_id: viewThread.current ?? undefined, project: project.id, from: "projects" }),
      signal: ctl.signal,
    }));
  }, [auth, running, project.id, watchRun]);

  /** Ctrl+Enter: a separate task in this project, in its own chat. You stay where you are. */
  const sendBackground = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    askNotify();
    setInput("");
    try {
      const ctl = new AbortController();
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ text, project: project.id, background: true, from: "projects" }),
        signal: ctl.signal,
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `chat ${r.status}`);
      ctl.abort();
      setNotice(`Started as its own task in ${project.name}. It shows in this project's chats.`);
      void loadThreads();
      void refreshRuns();
    } catch (e) { setError((e as Error).message); }
  }, [auth, project.id, project.name, loadThreads, refreshRuns]);

  const stop = useCallback(() => {
    const ctl = abort.current;
    const id = viewThread.current;
    if (!ctl) return;
    if (!id) { ctl.abort(); return; }
    void fetch("/api/chat/stop", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ thread_id: id }) })
      .catch(() => {})
      .finally(() => setTimeout(() => { if (abort.current === ctl) ctl.abort(); }, 4000));
  }, [auth]);

  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [turns]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  const openLink = useCallback((u: string) => { window.open(u, "_blank", "noopener,noreferrer"); }, []);
  const current = threads.find((t) => t.id === thread);
  const mineRunning = runs.filter((r) => r.project === project.id && r.status === "running");
  const here = mineRunning.find((r) => r.thread_id === thread);
  const elsewhere = mineRunning.filter((r) => r.thread_id !== thread);
  const lastUser = [...turns].reverse().find((t): t is Extract<ChatTurn, { role: "user" }> => t.role === "user")?.content;

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void sendBackground(input); }
    else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (running && input.trim()) setNotice(`${agent} is still on your last message in this chat. Ctrl+Enter starts this as its own task in ${project.name}.`);
      else void send(input);
    } else if (e.key === "Escape" && running) { e.preventDefault(); stop(); }
    else if (e.key === "ArrowUp" && !input && lastUser) { e.preventDefault(); setInput(lastUser); }
  };

  return (
    <section data-pane={index} aria-label={`Project ${project.name}`} onMouseDown={onFocus} onFocusCapture={onFocus}
      data-focused={focused ? "" : undefined} style={{ ["--pane-hue" as string]: String(project.hue) }}
      className={`project-pane relative hidden min-w-0 flex-1 flex-col first:flex lg:flex ${focused ? "lg:bg-[hsl(var(--bg-page))]" : "lg:bg-[hsl(var(--bg-surface)/0.35)]"}`}>
      {/* the pane's colour runs along its top edge */}
      <span aria-hidden className="absolute inset-x-0 top-0 h-0.5" style={{ background: dot(project.hue), opacity: focused ? 1 : 0.45 }} />
      <header className="flex min-w-0 shrink-0 flex-col gap-0.5 border-b border-[hsl(var(--border-default))] px-3 pb-1.5 pt-2">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: dot(project.hue) }} />
          <button type="button" onClick={onDetails} title={`${project.name}: brief, folder and memory${solo ? "" : ` (Alt+${index + 1} jumps here)`}`}
            className="min-w-[3rem] max-w-[55%] shrink-0 truncate text-sm font-semibold hover:underline">{project.name}</button>
          <div className="relative ml-auto min-w-0">
            <button type="button" onClick={() => setPicker((v) => !v)} aria-expanded={picker} title="This project's chats"
              className="flex max-w-full items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40">
              <MessageSquare className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{thread ? current?.title ?? "Chat" : "New chat"}</span>
              {elsewhere.length > 0 && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[hsl(var(--accent-base))]" aria-label={`${elsewhere.length} more working`} />}
              <ChevronDown className="h-3 w-3 shrink-0" />
            </button>
            {picker && (
              <div className="dense absolute right-0 top-full z-30 mt-1 w-72 overflow-hidden rounded-xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] shadow-2xl">
                <button type="button" onClick={() => { setPicker(false); onThread(null); setTimeout(() => box.current?.focus(), 0); }}
                  className="flex w-full items-center gap-2 border-b border-[hsl(var(--border-default))] px-3 py-2 text-left text-xs font-medium hover:bg-[hsl(var(--bg-elevated))]">
                  <Plus className="h-3.5 w-3.5" /> New chat in {project.name}
                </button>
                <ul className="max-h-72 overflow-y-auto py-1">
                  {threads.length === 0 && <li className="px-3 py-2 text-xs text-[hsl(var(--fg-dim))]">No chats yet.</li>}
                  {threads.map((t) => {
                    const busy = mineRunning.some((r) => r.thread_id === t.id);
                    return (
                      <li key={t.id}>
                        <button type="button" onClick={() => { setPicker(false); onThread(t.id); }}
                          className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-[hsl(var(--bg-elevated))] ${t.id === thread ? "text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-secondary))]"}`}>
                          {busy ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[hsl(var(--accent-base))]" /> : <span className="h-3 w-3 shrink-0" />}
                          <span className="min-w-0 flex-1 truncate">{t.title}</span>
                          <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--fg-dim))]">{ago(t.updated)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
          <button type="button" onClick={() => onThread(null)} title="New chat in this project" aria-label="New chat"
            className="rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]"><Plus className="h-4 w-4" /></button>
          <button type="button" onClick={onDetails} title="Brief, folder and memory" aria-label="Project details"
            className="rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]"><NotebookPen className="h-4 w-4" /></button>
          {onClose && (
            <button type="button" onClick={onClose} title="Close this pane (the project keeps working)" aria-label="Close pane"
              className="rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]"><X className="h-4 w-4" /></button>
          )}
        </div>
        <button type="button" title="Copy the folder path"
          onClick={() => { void navigator.clipboard?.writeText(project.folder).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }); }}
          className="group/folder flex min-w-0 max-w-full items-center gap-1 self-start overflow-hidden pl-[1.125rem] font-mono text-[10px] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
          <FolderOpen className="h-3 w-3 shrink-0" />
          <span className="truncate">{project.folder}</span>
          {copied ? <span className="shrink-0 text-[hsl(var(--status-ok))]">copied</span> : <Copy className="h-2.5 w-2.5 shrink-0 opacity-0 group-hover/folder:opacity-100" />}
        </button>
      </header>

      <div ref={scroller} onScroll={() => { const el = scroller.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
        className="min-h-0 flex-1 overflow-y-auto">
        <div className={`mx-auto flex flex-col gap-5 px-4 py-5 ${solo ? "max-w-3xl" : "max-w-2xl"}`}>
          {turns.length === 0 && !error && elsewhere.length > 0 && (
            <div className="rounded-xl border border-[hsl(var(--accent-base)/0.3)] bg-[hsl(var(--accent-base)/0.06)] p-2">
              <p className="px-1 pb-1 text-[11px] text-[hsl(var(--fg-dim))]">{agent} is already working in {project.name}:</p>
              {elsewhere.map((r) => (
                <button key={r.thread_id} type="button" onClick={() => onThread(r.thread_id)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[hsl(var(--bg-elevated))]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--accent-base))]" />
                  <span className="min-w-0 flex-1 truncate">{r.title}</span>
                  <span className="shrink-0 truncate text-[10px] text-[hsl(var(--fg-dim))]">{r.doing ?? "Working"}</span>
                </button>
              ))}
            </div>
          )}
          {turns.length === 0 && !error && <PaneEmpty project={project} agent={agent} onPick={(s) => void send(s)} />}
          {turns.map((t, i) =>
            t.role === "user"
              ? <UserBubble key={i} text={t.content} token={token} onLink={openLink} />
              : <AssistantBlock key={i} turn={t} live={running && i === turns.length - 1} agent={agent} onLink={openLink} />,
          )}
          {error && <p className="rounded-md border border-[hsl(var(--status-err)/0.3)] bg-[hsl(var(--status-err-dim))] px-3 py-2 text-xs text-[hsl(var(--status-err))]">{error}</p>}
        </div>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); void send(input); }} className="shrink-0 px-3 pb-3">
        {notice && (
          <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-3 py-1.5 text-[11px] text-[hsl(var(--fg-secondary))]" role="status">
            <Layers className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
            <span className="min-w-0 flex-1">{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-3 w-3" /></button>
          </div>
        )}
        {running && (
          <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2 rounded-xl border border-[hsl(var(--accent-base)/0.35)] bg-[hsl(var(--bg-page))] px-3 py-1.5 text-[11px]" aria-live="polite">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--accent-base))]" />
            <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-secondary))]">
              {here?.plan ? `Step ${Math.min(here.plan.done + 1, here.plan.total)} of ${here.plan.total} · ` : ""}{here?.doing ?? "Working"}
            </span>
            <span className="hidden shrink-0 text-[10px] text-[hsl(var(--fg-dim))] xl:inline">keeps going if you switch</span>
            <button type="button" onClick={stop} className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">Stop <kbd className="font-mono">Esc</kbd></button>
          </div>
        )}
        <div className="mx-auto flex max-w-3xl items-end gap-1.5 rounded-2xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-1.5 shadow-sm focus-within:border-[hsl(var(--accent-base)/0.6)] focus-within:shadow-[0_0_0_3px_hsl(var(--accent-base)/0.12)]">
          <textarea ref={box} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} rows={1}
            placeholder={running ? (solo ? `${agent} is working on ${project.name}. Esc to stop.` : "Working… Esc to stop") : solo ? `Message ${agent} about ${project.name}` : `Message ${agent}`}
            aria-label={`Message ${agent} about ${project.name}`}
            className="max-h-52 min-h-[34px] flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-[hsl(var(--fg-dim))]" />
          <button type="button" onClick={() => void sendBackground(input)} disabled={!input.trim()}
            title={`Start as its own task in ${project.name} (Ctrl+Enter)`} aria-label="Start as its own task"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] disabled:opacity-40">
            <Layers className="h-4 w-4" />
          </button>
          {running ? (
            <button type="button" onClick={stop} title="Stop (Esc)" aria-label="Stop"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--fg-secondary))] text-[hsl(var(--background))]"><Square className="h-3 w-3 fill-current" /></button>
          ) : (
            <button type="submit" disabled={!input.trim()} title="Send (Enter)" aria-label="Send"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white transition-opacity hover:opacity-90 disabled:bg-[hsl(var(--border-default))] disabled:text-[hsl(var(--fg-dim))]"
              style={input.trim() ? { background: dot(project.hue) } : undefined}><ArrowUp className="h-4 w-4" /></button>
          )}
        </div>
      </form>
    </section>
  );
}

function PaneEmpty({ project, agent, onPick }: { project: ProjectRow; agent: string; onPick: (s: string) => void }) {
  const picks = project.chats
    ? ["Where did we leave off, and what's next?", "Summarize what's in the project folder", "Update the project memory with where things stand"]
    : ["Make a plan for this project and save it in the folder", "Ask me what you need to know to get started", "Set up the folder with a README and a task list"];
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-2xl" style={{ background: tint(project.hue, 0.14) }}>
        <FolderKanban className="h-5 w-5" style={{ color: dot(project.hue) }} />
      </span>
      <div>
        <p className="text-base font-semibold">{project.name}</p>
        <p className="mx-auto mt-1 max-w-sm text-xs text-[hsl(var(--fg-dim))]">
          {project.brief || `${agent} works on this in its own folder and keeps its own memory, apart from your other projects.`}
        </p>
      </div>
      <div className="flex max-w-md flex-wrap justify-center gap-1.5">
        {picks.map((p) => (
          <button key={p} type="button" onClick={() => onPick(p)}
            className="rounded-full border border-[hsl(var(--border-default))] px-3 py-1 text-xs text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--accent-base)/0.5)] hover:text-[hsl(var(--fg-primary))]">
            {p}
          </button>
        ))}
      </div>
    </div>
  );
}

function Welcome({ agent, onCreate }: { agent: string; onCreate: () => void }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-lg text-center">
        <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-[hsl(var(--accent-base)/0.12)]">
          <FolderKanban className="h-6 w-6 text-[hsl(var(--accent-base))]" />
        </span>
        <h1 className="text-xl font-semibold">Run your projects in parallel</h1>
        <p className="mt-2 text-sm text-[hsl(var(--fg-secondary))]">
          Give each project its own workspace: its chats, a working folder and its own memory. {agent} works on two or three at once,
          you watch them side by side, and nothing from one leaks into another.
        </p>
        <ul className="mx-auto mt-4 grid max-w-md gap-1.5 text-left text-xs text-[hsl(var(--fg-dim))]">
          <li className="flex gap-2"><span className="text-[hsl(var(--accent-base))]">1</span> Name it and say what it&apos;s for. {agent} reads that before every message.</li>
          <li className="flex gap-2"><span className="text-[hsl(var(--accent-base))]">2</span> Hand it work. It keeps going when you switch to another project.</li>
          <li className="flex gap-2"><span className="text-[hsl(var(--accent-base))]">3</span> The list on the left shows what each one is doing, and you hear when one finishes.</li>
        </ul>
        <button type="button" onClick={onCreate}
          className="mt-5 inline-flex items-center gap-2 rounded-md bg-[hsl(var(--accent-base))] px-4 py-2 text-sm font-medium text-white shadow-sm hover:opacity-90">
          <Plus className="h-4 w-4" /> New project
        </button>
      </div>
    </div>
  );
}

// ---- dialogs ---------------------------------------------------------------------

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[8vh] backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={title} className="flex max-h-[84vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] shadow-2xl">
        <div className="flex items-center gap-2 border-b border-[hsl(var(--border-default))] px-4 py-3">
          <span className="flex-1 text-sm font-semibold">{title}</span>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}

const field = "w-full rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-3 py-2 text-sm outline-none focus:border-[hsl(var(--accent-base)/0.6)]";
const label = "mb-1 block text-xs font-medium text-[hsl(var(--fg-secondary))]";

function NewProject({ auth, home, agent, onClose, onCreated }: {
  auth: Record<string, string>; home: string; agent: string; onClose: () => void; onCreated: (p: Project) => void;
}) {
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sep = home.includes("\\") ? "\\" : "/";
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/projects", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ name, brief, folder: folder || undefined }) });
      const d = (await r.json()) as { project?: Project; error?: string };
      if (!r.ok || !d.project) throw new Error(d.error ?? `create ${r.status}`);
      onCreated(d.project);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <Sheet title="New project" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create(); }} className="space-y-3">
        <div>
          <label className={label} htmlFor="np-name">Name</label>
          <input id="np-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Website relaunch" className={field} maxLength={80} />
        </div>
        <div>
          <label className={label} htmlFor="np-brief">What is it?</label>
          <textarea id="np-brief" value={brief} onChange={(e) => setBrief(e.target.value)} rows={3} className={`${field} resize-y`}
            placeholder="Relaunch the agency site on Next.js by March. Owner: me. Keep the current brand colors." />
          <p className="mt-1 text-[11px] text-[hsl(var(--fg-dim))]">{agent} reads this before every message in this project.</p>
        </div>
        <div>
          <label className={label} htmlFor="np-folder">Working folder</label>
          <input id="np-folder" value={folder} onChange={(e) => setFolder(e.target.value)} className={`${field} font-mono text-xs`}
            placeholder={`${home}${sep}${(name.trim() || "Project name").replace(/[<>:"/\\|?*]/g, "")}`} />
          <p className="mt-1 text-[11px] text-[hsl(var(--fg-dim))]">Leave empty for a new folder there, or give an existing one (a repo, a client folder).</p>
        </div>
        {error && <p className="text-xs text-[hsl(var(--status-err))]">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-xs text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">Cancel</button>
          <button type="submit" disabled={!name.trim() || busy}
            className="flex items-center gap-1.5 rounded-md bg-[hsl(var(--accent-base))] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Create project
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function ProjectDetails({ auth, id, agent, onClose, onChanged, onDeleted }: {
  auth: Record<string, string>; id: string; agent: string; onClose: () => void; onChanged: () => void; onDeleted: () => void;
}) {
  const [p, setP] = useState<ProjectWithMemory | null>(null);
  const [draft, setDraft] = useState({ name: "", brief: "", folder: "", memory: "" });
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    void fetch(`/api/projects/${id}`, { headers: auth, cache: "no-store" }).then(async (r) => {
      const d = (await r.json()) as { project?: ProjectWithMemory; error?: string };
      if (!d.project) { setError(d.error ?? "Couldn't open the project."); return; }
      setP(d.project);
      setDraft({ name: d.project.name, brief: d.project.brief, folder: d.project.folder, memory: d.project.memory });
    });
  }, [auth, id]);

  const dirty = p && (draft.name !== p.name || draft.brief !== p.brief || draft.folder !== p.folder || draft.memory !== p.memory);
  const save = async () => {
    if (!p) return;
    setState("saving");
    setError(null);
    try {
      const r = await fetch(`/api/projects/${id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(draft) });
      const d = (await r.json()) as { project?: ProjectWithMemory; error?: string };
      if (!r.ok || !d.project) throw new Error(d.error ?? `save ${r.status}`);
      setP(d.project);
      setDraft({ name: d.project.name, brief: d.project.brief, folder: d.project.folder, memory: d.project.memory });
      setState("saved");
      onChanged();
      setTimeout(() => setState("idle"), 1500);
    } catch (e) { setError((e as Error).message); setState("idle"); }
  };
  const remove = async () => {
    if (!confirm) { setConfirm(true); return; }
    const r = await fetch(`/api/projects/${id}`, { method: "DELETE", headers: auth });
    if (r.ok) onDeleted(); else setError("Couldn't delete it.");
  };

  return (
    <Sheet title={p ? p.name : "Project"} onClose={onClose}>
      {!p ? (error ? <p className="text-xs text-[hsl(var(--status-err))]">{error}</p> : <Loader2 className="mx-auto h-5 w-5 animate-spin text-[hsl(var(--fg-dim))]" />) : (
        <div className="space-y-3">
          <div>
            <label className={label} htmlFor="pd-name">Name</label>
            <input id="pd-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={field} maxLength={80} />
          </div>
          <div>
            <label className={label} htmlFor="pd-brief">What is it?</label>
            <textarea id="pd-brief" value={draft.brief} onChange={(e) => setDraft({ ...draft, brief: e.target.value })} rows={3} className={`${field} resize-y`} />
          </div>
          <div>
            <label className={label} htmlFor="pd-folder">Working folder</label>
            <input id="pd-folder" value={draft.folder} onChange={(e) => setDraft({ ...draft, folder: e.target.value })} className={`${field} font-mono text-xs`} />
          </div>
          <div>
            <label className={label} htmlFor="pd-memory">Project memory</label>
            <textarea id="pd-memory" value={draft.memory} onChange={(e) => setDraft({ ...draft, memory: e.target.value })} rows={10} className={`${field} resize-y font-mono text-xs`} />
            <p className="mt-1 text-[11px] text-[hsl(var(--fg-dim))]">
              {agent} adds what it learns about this project here and reads it before every message. Only this project sees it.
              <span className="block truncate font-mono" title={p.memoryPath}>{p.memoryPath}</span>
            </p>
          </div>
          {error && <p className="text-xs text-[hsl(var(--status-err))]">{error}</p>}
          <div className="flex items-center gap-2 pt-1">
            <button type="button" onClick={() => void remove()} onBlur={() => setConfirm(false)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs ${confirm ? "bg-[hsl(var(--status-err))] text-white" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--status-err))]"}`}>
              <Trash2 className="h-3.5 w-3.5" /> {confirm ? "Delete project and its chats? Files stay." : "Delete project"}
            </button>
            <span className="flex-1" />
            <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-xs text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">Close</button>
            <button type="button" onClick={() => void save()} disabled={!dirty || state === "saving"}
              className="flex items-center gap-1.5 rounded-md bg-[hsl(var(--accent-base))] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50">
              {state === "saving" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{state === "saved" ? "Saved" : "Save"}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
