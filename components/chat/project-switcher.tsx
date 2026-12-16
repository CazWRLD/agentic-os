"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, FolderKanban, Loader2, MessageSquare, Orbit, Plus } from "lucide-react";
import { refreshRefs, useRefs } from "./ref-chip";
import { ago, projectDot } from "./thread-list";

/**
 * The project picker in the Chat header: shows where you are (Main, a plain
 * thread, or a project's chat) and jumps to any project without leaving Chat.
 * Each project can continue its latest chat or start a new one; the Projects
 * page stays one click away for side-by-side work. Alt+P opens it.
 */

export function ProjectSwitcher({ active, onMain, onGoMain, onContinue, onNewIn }: {
  /** The project of the chat on screen (or the new chat being started), if any. */
  active: string | null;
  onMain: boolean;
  onGoMain: () => void;
  /** Open the project's most recent chat (or a new one when it has none). */
  onContinue: (project: string) => void;
  onNewIn: (project: string) => void;
}) {
  const { projects, runs } = useRefs();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const current = active ? projects.find((p) => p.id === active) : undefined;

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "p" || e.key === "P")) { e.preventDefault(); setOpen((o) => !o); }
      else if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!open) return;
    void refreshRefs(true);
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const pick = (fn: () => void) => { setOpen(false); fn(); };

  return (
    <div ref={root} className="relative shrink-0">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}
        title={current ? `In the project “${current.name}”. Switch project or go back to Main (Alt+P)` : "Open a project's chat right here (Alt+P)"}
        className={`flex max-w-[180px] items-center gap-1.5 rounded-md border px-1.5 py-1 text-[11px] hover:bg-[hsl(var(--border-default))]/40 ${
          current ? "border-[hsl(var(--border-default))] text-[hsl(var(--fg-primary))]" : "border-transparent text-[hsl(var(--fg-dim))]"}`}>
        {current
          ? <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: projectDot(current.hue) }} />
          : <FolderKanban className="h-4 w-4 shrink-0" />}
        {/* With a project on screen the breadcrumb already names it: the button keeps just its dot. */}
        {!current && <span className="hidden truncate sm:inline">Projects</span>}
        <ChevronDown className="h-3 w-3 shrink-0" />
      </button>
      {open && (
        <div role="menu" aria-label="Projects" className="absolute right-0 top-full z-50 mt-1 w-72 overflow-hidden rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] text-xs shadow-xl">
          <button type="button" role="menuitem" onClick={() => pick(onGoMain)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-[hsl(var(--border-default))]/40">
            <Orbit className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
            <span className="flex-1 font-medium">Main</span>
            {onMain && <Check className="h-3.5 w-3.5 text-[hsl(var(--accent-base))]" />}
          </button>
          <div className="border-t border-[hsl(var(--border-default))] px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-[hsl(var(--fg-dim))]">Projects</div>
          {projects.length === 0 ? (
            <p className="px-3 pb-3 text-[11px] leading-relaxed text-[hsl(var(--fg-dim))]">No projects yet. Make one on the Projects page and its chats show up here.</p>
          ) : (
            <ul className="max-h-72 overflow-y-auto pb-1">
              {projects.map((p) => {
                const mine = runs.filter((r) => r.project === p.id);
                const working = mine.filter((r) => r.status === "running").length;
                const needs = mine.some((r) => r.status !== "running" && r.asks) || mine.some((r) => r.status === "running" && r.approval);
                return (
                  <li key={p.id} className={`dense group flex items-center gap-1 px-1 ${p.id === active ? "bg-[hsl(var(--accent-base)/0.08)]" : ""}`}>
                    <button type="button" role="menuitem" onClick={() => pick(() => onContinue(p.id))} title={p.chats ? `Continue the latest chat in ${p.name}` : `Start the first chat in ${p.name}`}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[hsl(var(--border-default))]/40">
                      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: projectDot(p.hue) }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-[hsl(var(--fg-primary))]">{p.name}</span>
                        <span className="flex items-center gap-1 truncate text-[10px] text-[hsl(var(--fg-dim))]">
                          {working ? <><Loader2 className="h-2.5 w-2.5 animate-spin" />{working} working</>
                            : needs ? <span className="text-amber-400">Needs you</span>
                            : p.chats ? <><MessageSquare className="h-2.5 w-2.5" />{p.chats} chat{p.chats === 1 ? "" : "s"} · {ago(p.last_active)}</>
                            : "No chats yet"}
                        </span>
                      </span>
                      {p.id === active && <Check className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />}
                    </button>
                    <button type="button" role="menuitem" onClick={() => pick(() => onNewIn(p.id))} title={`New chat in ${p.name}`} aria-label={`New chat in ${p.name}`}
                      className="rounded-md p-1.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]"><Plus className="h-3.5 w-3.5" /></button>
                  </li>
                );
              })}
            </ul>
          )}
          <a href={active ? `/projects?project=${encodeURIComponent(active)}` : "/projects"}
            className="flex items-center gap-1.5 border-t border-[hsl(var(--border-default))] px-3 py-2 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
            Manage projects side by side <ArrowUpRight className="h-3 w-3" />
          </a>
        </div>
      )}
    </div>
  );
}
