"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  BookOpen, Bot, BrainCircuit, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, Command,
  Compass, Crosshair, ExternalLink, LayoutDashboard, Mail, MessageSquare, ScanSearch, Search,
  Settings, Sparkles, Wrench, X,
} from "lucide-react";
import type { BrainNode, BrainType } from "@/lib/brain";

/**
 * The Brain view's left panel, in three tabs:
 *   Go       the rest of the OS, plus the brain's biggest hubs
 *   Find     browse every skill, tool, note and page in the brain by kind
 *   Focus    the selected node: what it is, where it lives in the OS, what it links to
 * Layout, effects and colour live on the Settings page (lib/brain-prefs).
 * Selecting a node (click, search, the assistant citing it) switches to Focus.
 */

type Tab = "go" | "find" | "focus";

const mono = "font-[family-name:var(--font-mono)]";

const DESTINATIONS = [
  { href: "/chat", label: "Chat", icon: MessageSquare, hint: "Talk it through" },
  { href: "/today", label: "Today", icon: LayoutDashboard, hint: "Brief and standup" },
  { href: "/inbox", label: "Inbox", icon: Mail, hint: "Mail to answer" },
  { href: "/memory", label: "Memory", icon: BrainCircuit, hint: "What it remembers" },
  { href: "/wiki", label: "Wiki", icon: BookOpen, hint: "Your pages" },
  { href: "/skills", label: "Skills", icon: Sparkles, hint: "Packs to run" },
  { href: "/teardowns", label: "Teardowns", icon: ScanSearch, hint: "Sites taken apart" },
  { href: "/sessions", label: "Sessions", icon: Bot, hint: "Agent runs" },
  { href: "/tools", label: "Tools", icon: Wrench, hint: "Connections" },
  { href: "/media", label: "Media Lab", icon: Clapperboard, hint: "Images and video" },
] as const;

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

export function BrainSidebar(props: {
  agent: string;
  nodes: BrainNode[];
  linkCount: number;
  hubs: { id: string; title: string; type: BrainType; degree: number }[];
  sel: BrainNode | undefined;
  linked: BrainNode[];
  colorOf: Map<BrainType, string>;
  accent: string;
  select: (id: string | null) => void;
  collapsed: boolean;
  setCollapsed: (fn: (c: boolean) => boolean) => void;
  colorMode: "type" | "heat"; setColorMode: (m: "type" | "heat") => void;
}) {
  const { agent, nodes, sel, linked, colorOf, accent, select, collapsed } = props;
  const [tab, setTab] = useState<Tab>("go");
  const [query, setQuery] = useState("");
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());

  // A new focus (click, search, or the assistant citing a note) brings up its card.
  useEffect(() => { if (sel) setTab("focus"); }, [sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const scored = nodes
      .map((n) => {
        const t = n.title.toLowerCase();
        const s = t === q ? 4 : t.startsWith(q) ? 3 : t.includes(q) ? 2 : n.excerpt.toLowerCase().includes(q) ? 1 : 0;
        return { n, s };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || b.n.degree - a.n.degree);
    return scored.slice(0, 7).map((x) => x.n);
  }, [query, nodes]);

  const pick = (id: string) => { select(id); setQuery(""); };

  // Linked nodes grouped by type, biggest group first.
  const groups = useMemo(() => {
    const m = new Map<BrainType, BrainNode[]>();
    for (const n of linked) (m.get(n.type) ?? m.set(n.type, []).get(n.type)!).push(n);
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [linked]);

  const panel = "rounded-xl border border-white/[0.07] bg-[#0a0d13]/90 shadow-[0_20px_60px_-30px_rgba(0,0,0,0.9)] backdrop-blur-md";
  const tabs: { id: Tab; label: string; icon: typeof Compass }[] = [
    { id: "go", label: "Go", icon: Compass },
    { id: "find", label: "Find", icon: Search },
    { id: "focus", label: "Focus", icon: Crosshair },
  ];

  return (
    <aside className={`absolute bottom-3 left-3 top-3 flex transition-transform duration-300 ${collapsed ? "-translate-x-[308px]" : ""}`}>
      <div className={`${panel} flex w-[300px] flex-col overflow-hidden`}>
        {/* Header: identity, search */}
        <div className="border-b border-white/[0.06] p-3.5 pb-3">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg" style={{ background: `linear-gradient(135deg, ${accent}, #22d3ee)` }}>
              <BrainCircuit className="h-4 w-4 text-black/80" />
            </span>
            <div className="min-w-0 flex-1">
              <div className={`${mono} text-[13px] font-bold tracking-wide`}>{agent.toUpperCase()} OS</div>
              <div className={`${mono} text-[10px] text-white/40`}>{nodes.length} nodes · {props.linkCount} links</div>
            </div>
            <button type="button" onClick={() => window.dispatchEvent(new Event("aos:quickjump"))} title="Jump to any page (Ctrl K)"
              className={`${mono} flex items-center gap-1 rounded-md border border-white/10 px-1.5 py-1 text-[10px] text-white/50 hover:border-white/25 hover:text-white`}>
              <Command className="h-3 w-3" />K
            </button>
          </div>
          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && matches[0]) pick(matches[0].id); if (e.key === "Escape") setQuery(""); }}
              placeholder="Find a note, skill or tool…" aria-label="Search the brain"
              className="w-full rounded-lg border border-white/10 bg-black/40 py-2 pl-8 pr-7 text-xs outline-none transition-colors placeholder:text-white/30 focus:border-white/25" />
            {query && (
              <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-white/40 hover:text-white">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {query && (
              <ul className="absolute left-0 right-0 top-full z-10 mt-1 overflow-hidden rounded-lg border border-white/10 bg-[#0d1118] py-1 shadow-2xl">
                {matches.length === 0 && <li className="px-3 py-2 text-[11px] text-white/40">Nothing in the brain matches “{query}”.</li>}
                {matches.map((n) => (
                  <li key={n.id}>
                    <button type="button" onClick={() => pick(n.id)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-white/75 hover:bg-white/5 hover:text-white">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorOf.get(n.type) }} />
                      <span className="min-w-0 flex-1 truncate">{n.title}</span>
                      <span className={`${mono} text-[9px] uppercase text-white/30`}>{n.type}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-3 gap-1 border-b border-white/[0.06] p-1.5" role="tablist">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-medium transition-colors ${tab === id ? "bg-white/[0.08] text-white" : "text-white/45 hover:text-white/80"}`}>
              <Icon className="h-3.5 w-3.5" style={tab === id ? { color: accent } : undefined} />
              {label}
              {id === "focus" && sel && <span className="h-1.5 w-1.5 rounded-full" style={{ background: accent }} />}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {tab === "go" && (
            <div className="space-y-4">
              <section>
                <SectionLabel>Open in the OS</SectionLabel>
                <div className="grid grid-cols-2 gap-1.5">
                  {DESTINATIONS.map(({ href, label, icon: Icon, hint }) => (
                    <Link key={href} href={href}
                      className="group rounded-lg border border-white/[0.06] bg-white/[0.02] p-2 transition-colors hover:border-white/15 hover:bg-white/[0.05]">
                      <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/85">
                        <Icon className="h-3.5 w-3.5 text-white/45 transition-colors group-hover:text-white" style={{ color: undefined }} />
                        {label}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-white/35">{hint}</span>
                    </Link>
                  ))}
                </div>
              </section>
              <section>
                <SectionLabel>Biggest hubs</SectionLabel>
                <ul className="space-y-0.5">
                  {props.hubs.map((h) => (
                    <li key={h.id}>
                      <button type="button" onClick={() => select(h.id)}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-white/70 hover:bg-white/5 hover:text-white">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: h.type === "Router" ? accent : colorOf.get(h.type) }} />
                        <span className="min-w-0 flex-1 truncate">{h.title}</span>
                        <span className="relative h-1 w-12 overflow-hidden rounded-full bg-white/[0.06]">
                          <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, (h.degree / (props.hubs[0]?.degree || 1)) * 100)}%`, background: accent, opacity: 0.7 }} />
                        </span>
                        <span className={`${mono} w-6 text-right text-[10px] text-white/35`}>{h.degree}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          )}

          {tab === "focus" && (sel ? (
            <div className="space-y-4">
              <section className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-3">
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ background: colorOf.get(sel.type) }} />
                  <span className={`${mono} text-[9px] uppercase tracking-wider text-white/45`}>{sel.type} · {sel.degree} links</span>
                  <button type="button" onClick={() => select(null)} title="Clear focus" aria-label="Clear focus" className="ml-auto text-white/35 hover:text-white">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="mt-1.5 text-[15px] font-semibold leading-snug text-white">{sel.title}</div>
                {sel.excerpt && <p className="mt-1.5 line-clamp-6 text-[11.5px] leading-relaxed text-white/55">{sel.excerpt}</p>}
                <div className="mt-3 grid grid-cols-2 gap-1.5">
                  {sel.href && (
                    <Link href={sel.href} className="flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-semibold text-black" style={{ background: accent }}>
                      Open <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                  <Link href={`/chat?q=${encodeURIComponent(`Tell me about "${sel.title}" from my brain, and what it connects to.`)}`}
                    className={`flex items-center justify-center gap-1.5 rounded-md border border-white/10 py-1.5 text-[11px] text-white/80 hover:border-white/25 hover:text-white ${sel.href ? "" : "col-span-2"}`}>
                    <MessageSquare className="h-3 w-3" /> Ask {agent}
                  </Link>
                </div>
                {TYPE_PAGE[sel.type] && (
                  <Link href={TYPE_PAGE[sel.type]!.href === "/tools" ? `/tools?q=${encodeURIComponent(sel.title)}` : TYPE_PAGE[sel.type]!.href} className="mt-2 flex items-center gap-1 text-[10.5px] text-white/40 hover:text-white/80">
                    {TYPE_PAGE[sel.type]!.href === "/tools" ? "Find it in Tools" : `All ${sel.type.toLowerCase()} in ${TYPE_PAGE[sel.type]!.label}`} <ChevronRight className="h-3 w-3" />
                  </Link>
                )}
              </section>

              {groups.length > 0 && (
                <section>
                  <SectionLabel>Connected to</SectionLabel>
                  <div className="space-y-1">
                    {groups.map(([type, items]) => {
                      const open = openGroups.has(type) || groups.length === 1;
                      const shown = open ? items : items.slice(0, 3);
                      return (
                        <div key={type} className="rounded-lg border border-white/[0.05]">
                          <button type="button" onClick={() => setOpenGroups((s) => { const n = new Set(s); if (n.has(type)) n.delete(type); else n.add(type); return n; })}
                            className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left">
                            <span className="h-2 w-2 rounded-full" style={{ background: colorOf.get(type) }} />
                            <span className="flex-1 text-[11px] font-medium text-white/70">{type}</span>
                            <span className={`${mono} text-[10px] text-white/35`}>{items.length}</span>
                            {items.length > 3 && <ChevronDown className={`h-3 w-3 text-white/35 transition-transform ${open ? "" : "-rotate-90"}`} />}
                          </button>
                          <ul className="pb-1">
                            {shown.map((n) => (
                              <li key={n.id}>
                                <button type="button" onClick={() => select(n.id)} className="w-full truncate px-2.5 py-1 pl-6 text-left text-[11.5px] text-white/55 hover:text-white">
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
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-4 py-10 text-center">
              <Crosshair className="h-6 w-6 text-white/25" />
              <p className="mt-3 text-[12px] font-medium text-white/70">Nothing in focus</p>
              <p className="mt-1 text-[11px] leading-relaxed text-white/40">
                Click a node, search above, or pick a hub. Its note, where it lives in the OS and everything it links to show up here.
              </p>
              <button type="button" onClick={() => select("router:agent")} className="mt-4 rounded-md border border-white/10 px-3 py-1.5 text-[11px] text-white/70 hover:border-white/25 hover:text-white">
                Start at the core
              </button>
            </div>
          ))}

          {tab === "find" && <FindTab nodes={nodes} colorOf={colorOf} accent={accent} select={select} selectedId={sel?.id} />}
        </div>

        {/* Footer: settings shortcut */}
        <div className="flex items-center justify-between border-t border-white/[0.06] px-3 py-2">
          <div className="flex rounded-md bg-black/40 p-0.5 text-[10.5px]" role="group" aria-label="Colour nodes by">
            {(["type", "heat"] as const).map((m) => (
              <button key={m} type="button" onClick={() => props.setColorMode(m)} className="rounded px-2 py-0.5 transition-colors"
                style={props.colorMode === m ? { background: accent, color: "#04120c", fontWeight: 600 } : { color: "rgba(255,255,255,0.5)" }}>
                {m === "type" ? "By type" : "Heatmap"}
              </button>
            ))}
          </div>
          <Link href="/settings#brain-view" title="Layout, effects and colour" className="flex items-center gap-1 text-[10.5px] text-white/40 hover:text-white">
            <Settings className="h-3.5 w-3.5" /> View settings
          </Link>
        </div>
      </div>
      <button type="button" onClick={() => props.setCollapsed((c) => !c)} title={collapsed ? "Show panel" : "Hide panel"}
        className={`${panel} ml-2 grid h-8 w-8 place-items-center self-start text-white/60 hover:text-white`} aria-label={collapsed ? "Show panel" : "Hide panel"}>
        {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
      </button>
    </aside>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className={`${mono} mb-1.5 px-0.5 text-[9.5px] uppercase tracking-[0.18em] text-white/35`}>{children}</div>;
}


const FIND_KINDS: { type: BrainType; label: string }[] = [
  { type: "Skills", label: "Skills" },
  { type: "Tools", label: "Tools" },
  { type: "Suites", label: "Suites" },
  { type: "Wiki", label: "Wiki" },
  { type: "Concepts", label: "Concepts" },
  { type: "Notes", label: "Notes" },
  { type: "Teardowns", label: "Teardowns" },
  { type: "Files", label: "Files" },
];

/** Browse the brain by kind (Skills, Tools, …) with a filter box; A to Z, biggest first on ties. */
function FindTab({ nodes, colorOf, accent, select, selectedId }: {
  nodes: BrainNode[]; colorOf: Map<BrainType, string>; accent: string;
  select: (id: string | null) => void; selectedId?: string;
}) {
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
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [nodes, kind, q]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {FIND_KINDS.filter((k) => counts.get(k.type)).map((k) => (
          <button key={k.type} type="button" onClick={() => setKind(k.type)}
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${kind === k.type ? "border-white/25 bg-white/[0.08] text-white" : "border-white/[0.07] text-white/50 hover:text-white/80"}`}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: colorOf.get(k.type) }} />
            {k.label}
            <span className={`${mono} text-[9.5px] text-white/35`}>{counts.get(k.type)}</span>
          </button>
        ))}
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Filter ${kind.toLowerCase()}…`} aria-label={`Filter ${kind}`}
          className="w-full rounded-lg border border-white/10 bg-black/40 py-1.5 pl-8 pr-2 text-xs outline-none placeholder:text-white/30 focus:border-white/25" />
      </div>
      <p className={`${mono} px-0.5 text-[9.5px] uppercase tracking-[0.18em] text-white/35`}>{list.length} {kind.toLowerCase()}</p>
      <ul className="space-y-0.5">
        {list.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => select(n.id)}
              className={`w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-white/5 ${n.id === selectedId ? "bg-white/[0.07]" : ""}`}>
              <span className="flex items-center gap-2 text-[12px] text-white/80">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: n.id === selectedId ? accent : colorOf.get(n.type) }} />
                <span className="min-w-0 flex-1 truncate">{n.title}</span>
                <span className={`${mono} text-[9.5px] text-white/30`}>{n.degree}</span>
              </span>
              {n.excerpt && <span className="mt-0.5 block truncate pl-3.5 text-[10.5px] text-white/35">{n.excerpt}</span>}
            </button>
          </li>
        ))}
        {list.length === 0 && <li className="px-2 py-3 text-[11px] text-white/40">No {kind.toLowerCase()} match “{q}”.</li>}
      </ul>
    </div>
  );
}