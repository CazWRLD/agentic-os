"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, Briefcase, Camera, ChevronDown, Code2, FileText, Film, Mail, Orbit, PenLine, Plug, Search, Sparkles,
  CalendarDays, Globe, Wrench, X,
} from "lucide-react";
import type { McpServer, ProfileSkill } from "@/lib/hermes-profile";
import { TASKS, findSkills, findTasks, runSkillPrompt, scoreText, skillsForTask, tasksFor, uniqueSkills, type Task } from "@/lib/skill-finder";

type Kind = "all" | "mcp" | "builtin" | "skills";

const TASK_ICON: Record<string, typeof Camera> = {
  photos: Camera, video: Film, email: Mail, content: PenLine, research: Globe, sales: Briefcase,
  money: FileText, planning: CalendarDays, code: Code2,
};

const card = "rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-3";
const h2 = "mb-3 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-[hsl(var(--fg-dim))]";
const pretty = (s: string) => s.replace(/[-_]/g, " ");

/**
 * Find what the assistant can do, in plain words. Start from a task
 * ("Photos & images") or type what you want done ("upload a photo"); results
 * cover skills, built-in tools and connected servers, plus quick actions.
 * "/" focuses the box; ?q=, ?task= and ?suite= prefill it.
 */
export function ToolFinder({ mcp, builtin, skills: all }: { mcp: McpServer[]; builtin: [string, string][]; skills: ProfileSkill[] }) {
  const skills = useMemo(() => uniqueSkills(all), [all]);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [task, setTask] = useState<string | null>(null);
  const [suite, setSuite] = useState<string | null>(null);
  const [showSuites, setShowSuites] = useState(false);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const u = new URL(window.location.href);
    const q0 = u.searchParams.get("q");
    const t0 = u.searchParams.get("task");
    const s0 = u.searchParams.get("suite");
    if (q0) setQ(q0);
    if (t0 && TASKS.some((t) => t.id === t0)) setTask(t0);
    if (s0) { setSuite(s0); setKind("skills"); }
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key === "/" && !(el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable))) {
        e.preventDefault();
        box.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const taskCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of skills) for (const id of tasksFor(s)) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  }, [skills]);

  const suites = useMemo(
    () => [...skills.reduce((m, s) => m.set(s.suite, (m.get(s.suite) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]),
    [skills],
  );

  const term = q.trim();
  const activeTask = TASKS.find((t) => t.id === task) ?? null;

  const pool = useMemo(() => {
    let list: ProfileSkill[] = skills;
    if (suite) list = list.filter((s) => s.suite === suite);
    if (activeTask) list = skillsForTask(list, activeTask.id);
    return term ? findSkills(list, term) : list;
  }, [skills, suite, activeTask, term]);

  const filterTool = (name: string, what: string) =>
    term ? scoreText(term, name, what) > 0 : activeTask ? tasksFor({ name, suite: "", description: what }).includes(activeTask.id) : true;
  const mcpHits = mcp.filter((m) => filterTool(m.name, m.name === "rea" ? "reverse engineer teardown of sites and apps" : `mcp server ${m.transport}`));
  const builtinHits = builtin.filter(([n, w]) => filterTool(n, w));
  const shortcuts: Task[] = activeTask ? [activeTask] : term ? findTasks(term) : [];

  const show = (k: Kind) => kind === "all" || kind === k;
  const browsing = !term && !suite && !activeTask && kind === "all";
  const total = (suite ? 0 : mcpHits.length + builtinHits.length) + pool.length;

  const chips: { k: Kind; label: string; n: number; icon: typeof Plug }[] = [
    { k: "all", label: "Everything", n: mcp.length + builtin.length + skills.length, icon: Search },
    { k: "skills", label: "Skills", n: skills.length, icon: Sparkles },
    { k: "builtin", label: "Built in", n: builtin.length, icon: Wrench },
    { k: "mcp", label: "Connected", n: mcp.length, icon: Plug },
  ];

  const clearAll = () => { setQ(""); setTask(null); setSuite(null); setKind("all"); box.current?.focus(); };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--fg-dim))]" />
          <input ref={box} value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { if (q) setQ(""); else clearAll(); } }}
            placeholder="What do you want to do? Try “upload a photo”, “send an invoice”, “write a post”"
            aria-label="Describe what you want to do"
            className="w-full rounded-xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-surface))] py-3.5 pl-11 pr-20 text-[15px] outline-none transition-colors placeholder:text-[hsl(var(--fg-dim))] focus:border-[hsl(var(--accent-base)/0.6)] focus:shadow-[0_0_0_4px_hsl(var(--accent-base)/0.12)]" />
          {q ? (
            <button type="button" onClick={() => setQ("")} aria-label="Clear" className="dense absolute right-3 top-1/2 -translate-y-1/2 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
              <X className="h-4 w-4" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded border border-[hsl(var(--border-default))] px-1.5 font-mono text-[10px] text-[hsl(var(--fg-dim))]">/</kbd>
          )}
        </div>
        <div className="dense flex flex-wrap items-center gap-1.5">
          {chips.map(({ k, label, n, icon: Icon }) => (
            <button key={k} type="button" onClick={() => setKind(k)}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${kind === k ? "border-[hsl(var(--accent-base)/0.5)] bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--fg-primary))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]"}`}>
              <Icon className="h-3.5 w-3.5" /> {label} <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">{n}</span>
            </button>
          ))}
          {activeTask && (
            <button type="button" onClick={() => setTask(null)}
              className="flex items-center gap-1 rounded-full bg-[hsl(var(--bg-elevated))] px-3 py-1.5 text-xs text-[hsl(var(--fg-primary))]">
              {activeTask.label} <X className="h-3 w-3" />
            </button>
          )}
          {suite && (
            <button type="button" onClick={() => setSuite(null)}
              className="flex items-center gap-1 rounded-full bg-[hsl(var(--bg-elevated))] px-3 py-1.5 text-xs text-[hsl(var(--fg-primary))]">
              Suite: {pretty(suite)} <X className="h-3 w-3" />
            </button>
          )}
          {!browsing && <span className="ml-auto font-mono text-[11px] text-[hsl(var(--fg-dim))]">{total} match{total === 1 ? "" : "es"}</span>}
        </div>
      </div>

      {/* Start from a task */}
      {browsing && (
        <section>
          <h2 className={h2}><Sparkles className="h-3.5 w-3.5" /> What do you want to do?</h2>
          <ul className="dense grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {TASKS.map((t) => {
              const Icon = TASK_ICON[t.id] ?? Sparkles;
              return (
                <li key={t.id}>
                  <button type="button" onClick={() => setTask(t.id)}
                    className={`${card} group flex w-full items-center gap-3 text-left transition-colors hover:border-[hsl(var(--accent-base)/0.45)] hover:bg-[hsl(var(--bg-elevated))]`}>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--accent-base))]">
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{t.label}</span>
                      <span className="block truncate text-xs text-[hsl(var(--fg-dim))]">{t.hint}</span>
                    </span>
                    <span className="font-mono text-[11px] text-[hsl(var(--fg-dim))]">{taskCounts.get(t.id) ?? 0}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Quick actions for the task the query points at */}
      {shortcuts.some((t) => t.actions?.length) && !suite && (
        <section>
          <h2 className={h2}><ArrowRight className="h-3.5 w-3.5" /> Do it now</h2>
          <div className="dense flex flex-wrap gap-2">
            {shortcuts.flatMap((t) => (t.actions ?? []).map((a) => {
              const Icon = TASK_ICON[t.id] ?? Sparkles;
              return (
                <Link key={t.id + a.href + a.label} href={a.href}
                  className="flex items-center gap-2 rounded-lg border border-[hsl(var(--accent-base)/0.35)] bg-[hsl(var(--accent-base)/0.08)] px-3 py-2 text-sm text-[hsl(var(--fg-primary))] transition-colors hover:bg-[hsl(var(--accent-base)/0.16)]">
                  <Icon className="h-4 w-4 text-[hsl(var(--accent-base))]" /> {a.label}
                </Link>
              );
            }))}
            {!activeTask && shortcuts.map((t) => (
              <button key={t.id} type="button" onClick={() => { setTask(t.id); setQ(""); }}
                className="rounded-lg border border-[hsl(var(--border-default))] px-3 py-2 text-sm text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]">
                All {t.label.toLowerCase()} skills ({taskCounts.get(t.id) ?? 0})
              </button>
            ))}
          </div>
        </section>
      )}

      {show("skills") && !browsing && pool.length > 0 && (
        <section>
          <h2 className={h2}><Sparkles className="h-3.5 w-3.5" /> Skills · {pool.length}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pool.slice(0, 120).map((s) => (
              <li key={s.path} className={`${card} flex flex-col`}>
                <div className="flex items-start justify-between gap-2">
                  <span className="font-mono text-[13px] font-semibold">{s.name}</span>
                  <span className="shrink-0 rounded bg-[hsl(var(--bg-elevated))] px-1.5 py-0.5 font-mono text-[9.5px] text-[hsl(var(--fg-dim))]">{pretty(s.suite)}</span>
                </div>
                {s.description && <p className="mt-1 line-clamp-2 flex-1 text-xs text-[hsl(var(--fg-dim))]">{s.description}</p>}
                <div className="dense mt-2.5 flex items-center gap-3 text-[11px]">
                  <Link href={`/chat?q=${encodeURIComponent(runSkillPrompt(s.name))}`}
                    className="rounded-md bg-[hsl(var(--accent-base))] px-2.5 py-1 font-medium text-white hover:opacity-90">Run in Chat</Link>
                  <Link href={`/?focus=${encodeURIComponent(`skill:${s.suite}/${s.name}`)}`} className="flex items-center gap-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><Orbit className="h-3 w-3" /> Show in Brain</Link>
                </div>
              </li>
            ))}
          </ul>
          {pool.length > 120 && <p className="mt-3 text-xs text-[hsl(var(--fg-dim))]">Showing 120 of {pool.length}. Type more to narrow it down.</p>}
        </section>
      )}

      {show("builtin") && !suite && builtinHits.length > 0 && (
        <section>
          <h2 className={h2}><Wrench className="h-3.5 w-3.5" /> Built in · {builtinHits.length}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {builtinHits.map(([name, what]) => (
              <li key={name} className={card}>
                <div className="font-mono text-[13px]">{name}</div>
                <div className="mt-0.5 text-xs text-[hsl(var(--fg-dim))]">{what}</div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {show("mcp") && !suite && mcpHits.length > 0 && (
        <section>
          <h2 className={h2}><Plug className="h-3.5 w-3.5" /> Connected (MCP) · {mcpHits.length}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {mcpHits.map((m) => (
              <li key={m.name} className={`${card} flex items-start justify-between gap-2`}>
                <div>
                  <div className="font-mono text-sm font-bold">{m.name}</div>
                  <div className="mt-0.5 text-xs text-[hsl(var(--fg-dim))]">
                    {m.name === "rea" ? "Reverse Engineer Anything: teardowns of sites and apps" : `MCP server · ${m.transport}`}
                  </div>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[9px] font-bold ${m.enabled ? "bg-[hsl(var(--status-ok))] text-black" : "border border-[hsl(var(--border-strong))] text-[hsl(var(--fg-dim))]"}`}>
                  {m.enabled ? "CONNECTED" : "OFF"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Browse by suite, tucked away: most people start from a task */}
      {(browsing || kind === "skills") && !suite && !term && !activeTask && (
        <section>
          <button type="button" onClick={() => setShowSuites((v) => !v)}
            className={`${h2} dense hover:text-[hsl(var(--fg-primary))]`}>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showSuites ? "" : "-rotate-90"}`} /> Browse by suite · {suites.length} suites · {skills.length} skills
          </button>
          {showSuites && (
            <ul className="dense grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {suites.map(([s, n]) => (
                <li key={s}>
                  <button type="button" onClick={() => { setSuite(s); setKind("skills"); }}
                    className={`${card} flex w-full items-center justify-between py-2 text-left transition-colors hover:border-[hsl(var(--accent-base)/0.4)]`}>
                    <span className="font-mono text-[12.5px]">{pretty(s)}</span>
                    <span className="font-mono text-[11px] text-[hsl(var(--fg-dim))]">{n}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {!browsing && total === 0 && (
        <p className="rounded-lg border border-dashed border-[hsl(var(--border-strong))] p-6 text-center text-sm text-[hsl(var(--fg-dim))]">
          Nothing matches “{q}”. <Link href={`/chat?q=${encodeURIComponent(`Do you have a tool or skill for: ${q}?`)}`} className="text-[hsl(var(--accent-base))] hover:underline">Ask in Chat</Link> if it can do it another way.
        </p>
      )}
    </div>
  );
}
