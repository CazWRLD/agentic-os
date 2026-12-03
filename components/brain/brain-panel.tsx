"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ChevronDown, ChevronRight, CornerDownLeft, Crosshair, ExternalLink, History, MessageSquare, Search, Settings, Sparkles, X, type LucideIcon } from "lucide-react";
import { findSkills, runSkillPrompt } from "@/lib/skill-finder";
import type { BrainNode, BrainType } from "@/lib/brain";
import type { BrainPanelState } from "@/lib/brain-panel";
import { cn } from "@/lib/cn";

/**
 * Brain's part of the one side panel (components/nav.tsx). On the Brain page
 * the panel gets a brain search box and two tabs next to Pages:
 *   Find     browse every skill, tool, note and page in the brain by kind
 *   Focus    the selected node, what it links to, and the biggest hubs when nothing is selected
 */

const dim = "text-[hsl(var(--fg-dim))]";
const label = "font-mono text-[10px] uppercase tracking-[0.16em] text-[hsl(var(--fg-dim))]";

/** Where a node lives in the rest of the OS, when its type has a page of its own. */
const TYPE_PAGE: Partial<Record<BrainType, { href: string; label: string }>> = {
  Wiki: { href: "/wiki", label: "Wiki" },
  Concepts: { href: "/wiki", label: "Wiki" },
  Skills: { href: "/tools", label: "Tools" },
  Suites: { href: "/tools", label: "Tools" },
  Tools: { href: "/tools", label: "Tools" },
  Teardowns: { href: "/teardowns", label: "Teardowns" },
  Notes: { href: "/memory", label: "Memory" },
  Files: { href: "/sources", label: "Sources" },
};

const Dot = ({ color, small }: { color?: string; small?: boolean }) => (
  <span className={cn("shrink-0 rounded-full", small ? "h-1.5 w-1.5" : "h-2 w-2")} style={{ background: color }} />
);

export type SearchPage = { href: string; label: string; icon: LucideIcon; keywords?: string; group: string };
export type SearchSkill = { name: string; suite: string; description: string };
type Hit = { key: string; group: "Pages" | "Brain" | "Skills" | "Ask"; label: string; sub?: string; icon?: LucideIcon; dot?: string; run: () => void };

/**
 * One search box for the Brain page: pages, everything in the brain, and skills,
 * with "Ask <agent>" as the last row. "/" focuses it from anywhere on the page.
 */
export function BrainSearch({ b, pages, skills }: { b: BrainPanelState; pages: SearchPage[]; skills: SearchSkill[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || t?.closest("input, textarea, [contenteditable=true]")) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const done = () => { setQuery(""); ref.current?.blur(); };
  const hits = useMemo<Hit[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const pageHits = pages
      .map((p) => {
        const l = p.label.toLowerCase();
        return { p, s: l.startsWith(q) ? 3 : l.includes(q) ? 2 : (p.keywords ?? "").includes(q) ? 1 : 0 };
      })
      .filter((x) => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 3)
      .map<Hit>(({ p }) => ({ key: `page:${p.href}`, group: "Pages", label: p.label, sub: p.group, icon: p.icon, run: () => { done(); router.push(p.href); } }));
    const nodeHits = b.nodes
      .map((n) => {
        const t = n.title.toLowerCase();
        return { n, s: t === q ? 4 : t.startsWith(q) ? 3 : t.includes(q) ? 2 : n.excerpt.toLowerCase().includes(q) ? 1 : 0 };
      })
      .filter((x) => x.s > 0).sort((x, y) => y.s - x.s || y.n.degree - x.n.degree).slice(0, 6)
      .map<Hit>(({ n }) => ({ key: n.id, group: "Brain", label: n.title, sub: n.type, dot: b.colorOf.get(n.type), run: () => { b.select(n.id); done(); } }));
    const inBrain = new Set(nodeHits.map((h) => h.label.toLowerCase()));
    const skillHits = q.length < 2 ? [] : findSkills(skills, q)
      .filter((k) => !inBrain.has(k.name.toLowerCase()) && (inBrain.add(k.name.toLowerCase()), true)).slice(0, 3)
      .map<Hit>((k) => ({ key: `skill:${k.suite}/${k.name}`, group: "Skills", label: k.name, sub: "Run", icon: Sparkles,
        run: () => { done(); router.push(`/chat?q=${encodeURIComponent(runSkillPrompt(k.name))}`); } }));
    const ask: Hit = { key: "ask", group: "Ask", label: `Ask ${b.agent}: “${query.trim()}”`, icon: MessageSquare,
      run: () => { const t = query.trim(); done(); router.push(`/chat?q=${encodeURIComponent(t)}`); } };
    return [...pageHits, ...nodeHits, ...skillHits, ask];
  }, [query, pages, skills, b, router]);
  useEffect(() => setSel(0), [query]);

  return (
    <div className="relative">
      <Search className={cn("pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2", dim)} />
      <input ref={ref} value={query} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, hits.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
          else if (e.key === "Enter" && hits[sel]) { e.preventDefault(); hits[sel].run(); }
          else if (e.key === "Escape") done();
        }}
        placeholder="Search pages, brain, skills…" aria-label="Search pages, the brain and skills" data-autocorrect="off"
        className="w-full rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] py-1.5 pl-8 pr-7 text-xs text-[hsl(var(--fg-primary))] outline-none transition-colors placeholder:text-[hsl(var(--fg-dim))] focus:border-[hsl(var(--accent-base)/0.6)]" />
      {query ? (
        <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className={cn("absolute right-2 top-1/2 -translate-y-1/2 hover:text-[hsl(var(--fg-primary))]", dim)}>
          <X className="h-3.5 w-3.5" />
        </button>
      ) : (
        <kbd className={cn("pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-[hsl(var(--border-default))] px-1 font-mono text-[9px]", dim)}>/</kbd>
      )}
      {query && (
        <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-[60vh] overflow-y-auto rounded-md border border-[hsl(var(--border-default))] py-1 shadow-2xl" style={{ background: "hsl(var(--bg-surface))" }}>
          {hits.map((h, i) => {
            const Icon = h.icon;
            const head = i === 0 || hits[i - 1].group !== h.group;
            return (
              <li key={h.key}>
                {head && h.group !== "Ask" && <div className={cn(label, "px-3 pb-0.5 pt-1.5")}>{h.group}</div>}
                {head && h.group === "Ask" && <div className="mx-2 my-1 border-t border-[hsl(var(--border-default))]" />}
                <button type="button" onMouseEnter={() => setSel(i)} onClick={h.run}
                  className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px]",
                    i === sel ? "bg-[hsl(var(--accent-base)/0.10)] text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))]")}>
                  {Icon ? <Icon className={cn("h-3.5 w-3.5 shrink-0", h.group === "Pages" ? dim : "text-[hsl(var(--accent-base))]")} /> : <Dot color={h.dot} />}
                  <span className={cn("min-w-0 flex-1 truncate", h.group === "Skills" && "font-mono text-[11.5px]")}>{h.label}</span>
                  {h.sub && <span className={cn("shrink-0 font-mono text-[9px] uppercase", dim)}>{h.sub}</span>}
                  {i === sel && <CornerDownLeft className={cn("h-3 w-3 shrink-0", dim)} />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The selected node; with nothing selected, the biggest hubs to start from. */
export function BrainFocus({ b }: { b: BrainPanelState }) {
  const { sel, linked, colorOf, select, agent } = b;
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const groups = useMemo(() => {
    const m = new Map<BrainType, BrainNode[]>();
    for (const n of linked) (m.get(n.type) ?? m.set(n.type, []).get(n.type)!).push(n);
    return [...m.entries()].sort((x, y) => y[1].length - x[1].length);
  }, [linked]);

  if (!sel) {
    return (
      <div className="space-y-3 px-1">
        <div className="rounded-lg border border-dashed border-[hsl(var(--border-default))] px-3 py-3 text-center">
          <Crosshair className={cn("mx-auto h-5 w-5", dim)} />
          <p className="mt-1.5 text-[12px] font-medium text-[hsl(var(--fg-secondary))]">Nothing in focus</p>
          <p className={cn("mt-0.5 text-[11px] leading-relaxed", dim)}>Click a node, search above, or start from a hub.</p>
          <button type="button" onClick={() => select("router:agent")}
            className="mt-2 rounded-md border border-[hsl(var(--border-default))] px-2.5 py-1 text-[11px] text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--accent-base)/0.5)] hover:text-[hsl(var(--fg-primary))]">
            Start at the core
          </button>
        </div>
        <Recent b={b} />
        <Hubs b={b} />
      </div>
    );
  }

  const page = TYPE_PAGE[sel.type];
  return (
    <div className="space-y-3 px-1">
      <section className="rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] p-3">
        <div className="flex items-center gap-1.5">
          {b.trail.length > 0 && (
            <button type="button" onClick={b.back} title={`Back to ${b.trail[b.trail.length - 1].title}`} aria-label="Back"
              className={cn("-ml-1 mr-0.5 rounded p-0.5 hover:bg-[hsl(var(--bg-surface))] hover:text-[hsl(var(--fg-primary))]", dim)}>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <Dot color={colorOf.get(sel.type)} />
          <span className={cn("font-mono text-[9px] uppercase tracking-wider", dim)}>{sel.type} · {sel.degree} links</span>
          <button type="button" onClick={() => select(null)} title="Clear focus" aria-label="Clear focus" className={cn("ml-auto hover:text-[hsl(var(--fg-primary))]", dim)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="mt-1.5 text-[14px] font-semibold leading-snug text-[hsl(var(--fg-primary))]">{sel.title}</div>
        {sel.excerpt && <p className="mt-1 line-clamp-5 text-[11.5px] leading-relaxed text-[hsl(var(--fg-secondary))]">{sel.excerpt}</p>}
        <div className="mt-2.5 grid grid-cols-2 gap-1.5">
          {sel.href && (
            <Link href={sel.href} className="flex items-center justify-center gap-1.5 rounded-md bg-[hsl(var(--accent-base))] py-1.5 text-[11px] font-semibold text-white hover:opacity-90">
              Open <ExternalLink className="h-3 w-3" />
            </Link>
          )}
          <Link href={`/chat?q=${encodeURIComponent(`Tell me about "${sel.title}" from my brain, and what it connects to.`)}`}
            className={cn("flex items-center justify-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] py-1.5 text-[11px] text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--accent-base)/0.5)] hover:text-[hsl(var(--fg-primary))]", !sel.href && "col-span-2")}>
            <MessageSquare className="h-3 w-3" /> Ask {agent}
          </Link>
        </div>
        {page && (
          <Link href={page.href === "/tools" ? `/tools?q=${encodeURIComponent(sel.title)}` : page.href} className={cn("mt-2 flex items-center gap-1 text-[10.5px] hover:text-[hsl(var(--fg-primary))]", dim)}>
            {page.href === "/tools" ? "Find it in Tools" : `All ${sel.type.toLowerCase()} in ${page.label}`} <ChevronRight className="h-3 w-3" />
          </Link>
        )}
      </section>

      {groups.length > 0 && (
        <section>
          <div className={cn(label, "mb-1.5 px-1")}>Connected to</div>
          <div className="space-y-1">
            {groups.map(([type, items]) => {
              const open = openGroups.has(type) || groups.length === 1;
              const shown = open ? items : items.slice(0, 3);
              return (
                <div key={type} className="rounded-md border border-[hsl(var(--border-default))]">
                  <button type="button" onClick={() => setOpenGroups((s) => { const n = new Set(s); if (n.has(type)) n.delete(type); else n.add(type); return n; })}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left">
                    <Dot color={colorOf.get(type)} />
                    <span className="flex-1 text-[11px] font-medium text-[hsl(var(--fg-secondary))]">{type}</span>
                    <span className={cn("font-mono text-[10px]", dim)}>{items.length}</span>
                    {items.length > 3 && <ChevronDown className={cn("h-3 w-3 transition-transform", dim, !open && "-rotate-90")} />}
                  </button>
                  <ul className="pb-1">
                    {shown.map((n) => (
                      <li key={n.id}>
                        <button type="button" onClick={() => select(n.id)} className="w-full truncate px-2.5 py-1 pl-6 text-left text-[11.5px] text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]">
                          {n.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <Recent b={b} />
    </div>
  );
}

/** The last few nodes in focus, newest first. */
function Recent({ b }: { b: BrainPanelState }) {
  const items = [...b.trail].reverse().filter((n) => n.id !== b.sel?.id).slice(0, 5);
  if (!items.length) return null;
  return (
    <section>
      <div className={cn(label, "mb-1 flex items-center gap-1 px-1")}><History className="h-3 w-3" /> Recent</div>
      <div className="flex flex-wrap gap-1 px-0.5">
        {items.map((n) => (
          <button key={n.id} type="button" onClick={() => b.select(n.id)} title={n.title}
            className="flex max-w-full items-center gap-1.5 rounded-full border border-[hsl(var(--border-default))] px-2 py-0.5 text-[11px] text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--accent-base)/0.5)] hover:text-[hsl(var(--fg-primary))]">
            <Dot color={b.colorOf.get(n.type)} small />
            <span className="max-w-[150px] truncate">{n.title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Hubs({ b }: { b: BrainPanelState }) {
  const top = b.hubs[0]?.degree || 1;
  return (
    <section>
      <div className={cn(label, "mb-1 px-1")}>Biggest hubs</div>
      <ul>
        {b.hubs.map((h) => (
          <li key={h.id}>
            <button type="button" onClick={() => b.select(h.id)}
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-[5px] text-left text-[12px] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-elevated))] hover:text-[hsl(var(--fg-primary))]">
              <Dot color={h.type === "Router" ? b.accent : b.colorOf.get(h.type)} />
              <span className="min-w-0 flex-1 truncate">{h.title}</span>
              <span className="relative h-1 w-10 overflow-hidden rounded-full bg-[hsl(var(--border-default))]">
                <span className="absolute inset-y-0 left-0 rounded-full bg-[hsl(var(--accent-base))]" style={{ width: `${Math.min(100, (h.degree / top) * 100)}%` }} />
              </span>
              <span className={cn("w-6 text-right font-mono text-[10px]", dim)}>{h.degree}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const FIND_KINDS: BrainType[] = ["Skills", "Tools", "Suites", "Wiki", "Concepts", "Notes", "Teardowns", "Files"];

/** Browse the brain by kind (Skills, Tools, …) with a filter box; A to Z. */
export function BrainFind({ b }: { b: BrainPanelState }) {
  const { nodes, colorOf, select, sel } = b;
  const [kind, setKind] = useState<BrainType>("Skills");
  const [q, setQ] = useState("");
  const counts = useMemo(() => {
    const m = new Map<BrainType, number>();
    for (const n of nodes) m.set(n.type, (m.get(n.type) ?? 0) + 1);
    return m;
  }, [nodes]);
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return nodes
      .filter((n) => n.type === kind && (!term || n.title.toLowerCase().includes(term) || n.excerpt.toLowerCase().includes(term)))
      .sort((x, y) => x.title.localeCompare(y.title));
  }, [nodes, kind, q]);

  return (
    <div className="space-y-2.5 px-1">
      <div className="flex flex-wrap gap-1">
        {FIND_KINDS.filter((k) => counts.get(k)).map((k) => (
          <button key={k} type="button" onClick={() => setKind(k)}
            className={cn("flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
              kind === k ? "border-[hsl(var(--accent-base)/0.5)] bg-[hsl(var(--accent-base)/0.10)] text-[hsl(var(--fg-primary))]"
                : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]")}>
            <Dot color={colorOf.get(k)} small />
            {k}
            <span className={cn("font-mono text-[9.5px]", dim)}>{counts.get(k)}</span>
          </button>
        ))}
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Filter ${kind.toLowerCase()}…`} aria-label={`Filter ${kind}`} data-autocorrect="off"
        className="w-full rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] px-2.5 py-1.5 text-xs text-[hsl(var(--fg-primary))] outline-none placeholder:text-[hsl(var(--fg-dim))] focus:border-[hsl(var(--accent-base)/0.6)]" />
      <p className={cn(label, "px-1")}>{list.length} {kind.toLowerCase()}</p>
      <ul>
        {list.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => select(n.id)}
              className={cn("w-full rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-[hsl(var(--bg-elevated))]", n.id === sel?.id && "bg-[hsl(var(--accent-base)/0.10)]")}>
              <span className="flex items-center gap-2 text-[12px] text-[hsl(var(--fg-primary))]">
                <Dot color={colorOf.get(n.type)} small />
                <span className="min-w-0 flex-1 truncate">{n.title}</span>
                <span className={cn("font-mono text-[9.5px]", dim)}>{n.degree}</span>
              </span>
              {n.excerpt && <span className={cn("mt-0.5 block truncate pl-3.5 text-[10.5px]", dim)}>{n.excerpt}</span>}
            </button>
          </li>
        ))}
        {list.length === 0 && <li className={cn("px-2 py-3 text-[11px]", dim)}>No {kind.toLowerCase()} match “{q}”.</li>}
      </ul>
    </div>
  );
}

/** Colour mode and a link to the graph's settings, above the Hermes status on the Brain page. */
export function BrainViewControls({ b }: { b: BrainPanelState }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <div className="flex rounded-md bg-[hsl(var(--bg-elevated))] p-0.5 text-[10.5px]" role="group" aria-label="Colour nodes by">
        {(["type", "heat"] as const).map((m) => (
          <button key={m} type="button" onClick={() => b.setColorMode(m)}
            className={cn("rounded px-2 py-0.5 transition-colors",
              b.colorMode === m ? "bg-[hsl(var(--accent-base))] font-semibold text-white" : "text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]")}>
            {m === "type" ? "By type" : "Heatmap"}
          </button>
        ))}
      </div>
      <Link href="/settings#brain-view" title="Layout, effects and colour" className={cn("flex items-center gap-1 text-[10.5px] hover:text-[hsl(var(--fg-primary))]", dim)}>
        <Settings className="h-3.5 w-3.5" /> View
      </Link>
    </div>
  );
}
