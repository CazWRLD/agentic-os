"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Orbit, Plug, Search, Sparkles, Wrench, X } from "lucide-react";
import type { McpServer, ProfileSkill } from "@/lib/hermes-profile";

type Kind = "all" | "mcp" | "builtin" | "skills";

/**
 * Search everything the assistant can reach: MCP servers, built-in tools and
 * every skill (by name, suite or what it does). "/" focuses the box; ?q= and
 * ?suite= prefill it (the Brain view links here).
 */
export function ToolFinder({ mcp, builtin, skills }: { mcp: McpServer[]; builtin: [string, string][]; skills: ProfileSkill[] }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [suite, setSuite] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const u = new URL(window.location.href);
    const q0 = u.searchParams.get("q");
    const s0 = u.searchParams.get("suite");
    if (q0) setQ(q0);
    if (s0) { setSuite(s0); setKind("skills"); }
    box.current?.focus();
  }, []);

  const suites = useMemo(
    () => [...skills.reduce((m, s) => m.set(s.suite, (m.get(s.suite) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]),
    [skills],
  );

  const term = q.trim().toLowerCase();
  const has = (...xs: (string | undefined)[]) => !term || xs.some((x) => x?.toLowerCase().replace(/[-_]/g, " ").includes(term.replace(/[-_]/g, " ")));
  const mcpHits = mcp.filter((m) => has(m.name, m.transport, m.name === "rea" ? "reverse engineer teardown" : ""));
  const builtinHits = builtin.filter(([n, w]) => has(n, w));
  const skillHits = skills
    .filter((s) => (!suite || s.suite === suite) && has(s.name, s.suite, s.description))
    .sort((a, b) => {
      const an = a.name.toLowerCase().startsWith(term) ? 0 : 1;
      const bn = b.name.toLowerCase().startsWith(term) ? 0 : 1;
      return an - bn || a.name.localeCompare(b.name);
    });

  const show = (k: Kind) => kind === "all" || kind === k;
  const browsing = !term && !suite && kind === "all";
  const total = mcpHits.length + builtinHits.length + skillHits.length;

  const chips: { k: Kind; label: string; n: number; icon: typeof Plug }[] = [
    { k: "all", label: "Everything", n: mcp.length + builtin.length + skills.length, icon: Search },
    { k: "mcp", label: "Connected", n: mcp.length, icon: Plug },
    { k: "builtin", label: "Built in", n: builtin.length, icon: Wrench },
    { k: "skills", label: "Skills", n: skills.length, icon: Sparkles },
  ];

  const card = "rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-3";
  const h2 = "mb-3 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-[hsl(var(--fg-dim))]";

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--fg-dim))]" />
          <input ref={box} value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }}
            placeholder="Find a tool or skill: try “browser”, “email”, “teardown”, “seo”…"
            aria-label="Find a tool or skill"
            className="w-full rounded-xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-surface))] py-3 pl-10 pr-10 text-sm outline-none transition-colors placeholder:text-[hsl(var(--fg-dim))] focus:border-[hsl(var(--accent-base)/0.6)] focus:shadow-[0_0_0_4px_hsl(var(--accent-base)/0.12)]" />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label="Clear" className="dense absolute right-3 top-1/2 -translate-y-1/2 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="dense flex flex-wrap items-center gap-1.5">
          {chips.map(({ k, label, n, icon: Icon }) => (
            <button key={k} type="button" onClick={() => { setKind(k); if (k !== "skills") setSuite(null); }}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${kind === k ? "border-[hsl(var(--accent-base)/0.5)] bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--fg-primary))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]"}`}>
              <Icon className="h-3.5 w-3.5" /> {label} <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">{n}</span>
            </button>
          ))}
          {suite && (
            <button type="button" onClick={() => setSuite(null)}
              className="flex items-center gap-1 rounded-full bg-[hsl(var(--bg-elevated))] px-3 py-1.5 text-xs text-[hsl(var(--fg-primary))]">
              Suite: {suite.replace(/[-_]/g, " ")} <X className="h-3 w-3" />
            </button>
          )}
          {!browsing && <span className="ml-auto font-mono text-[11px] text-[hsl(var(--fg-dim))]">{total} match{total === 1 ? "" : "es"}</span>}
        </div>
      </div>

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

      {show("skills") && (browsing ? (
        <section>
          <h2 className={h2}><Sparkles className="h-3.5 w-3.5" /> Skill suites · {skills.length} skills · pick one to see its skills</h2>
          <ul className="dense grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {suites.map(([s, n]) => (
              <li key={s}>
                <button type="button" onClick={() => { setSuite(s); setKind("skills"); }}
                  className={`${card} flex w-full items-center justify-between text-left transition-colors hover:border-[hsl(var(--accent-base)/0.4)]`}>
                  <span className="font-mono text-[13px]">{s.replace(/[-_]/g, " ")}</span>
                  <span className="font-mono text-[11px] text-[hsl(var(--fg-dim))]">{n}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : skillHits.length > 0 && (
        <section>
          <h2 className={h2}><Sparkles className="h-3.5 w-3.5" /> Skills · {skillHits.length}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {skillHits.slice(0, 150).map((s) => (
              <li key={s.path} className={`${card} flex flex-col`}>
                <div className="flex items-start justify-between gap-2">
                  <span className="font-mono text-[13px] font-semibold">{s.name}</span>
                  <span className="shrink-0 rounded bg-[hsl(var(--bg-elevated))] px-1.5 py-0.5 font-mono text-[9.5px] text-[hsl(var(--fg-dim))]">{s.suite.replace(/[-_]/g, " ")}</span>
                </div>
                {s.description && <p className="mt-1 line-clamp-2 text-xs text-[hsl(var(--fg-dim))]">{s.description}</p>}
                <div className="dense mt-2 flex gap-3 text-[11px]">
                  <Link href={`/chat?q=${encodeURIComponent(`Use your ${s.name} skill. First tell me what you need from me.`)}`} className="text-[hsl(var(--accent-base))] hover:underline">Run in Chat</Link>
                  <Link href={`/?focus=${encodeURIComponent(`skill:${s.suite}/${s.name}`)}`} className="flex items-center gap-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><Orbit className="h-3 w-3" /> Show in Brain</Link>
                </div>
              </li>
            ))}
          </ul>
          {skillHits.length > 150 && <p className="mt-3 text-xs text-[hsl(var(--fg-dim))]">Showing 150 of {skillHits.length}. Type more to narrow it down.</p>}
        </section>
      ))}

      {!browsing && total === 0 && (
        <p className="rounded-lg border border-dashed border-[hsl(var(--border-strong))] p-6 text-center text-sm text-[hsl(var(--fg-dim))]">
          Nothing matches “{q}”. <Link href={`/chat?q=${encodeURIComponent(`Do you have a tool or skill for: ${q}?`)}`} className="text-[hsl(var(--accent-base))] hover:underline">Ask Celeste</Link> if it can do it another way.
        </p>
      )}
    </div>
  );
}
