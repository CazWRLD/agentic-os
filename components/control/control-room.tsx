"use client";
/**
 * Control room: who's doing what right now (reel 2's conductor card + reel 1's running-agents
 * strip), the health of everything the assistant leans on, the vault in numbers, and spend.
 * All reads; the only action is asking the assistant, which opens Chat with the question.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, CornerDownLeft, Hand, Loader2, Orbit, RefreshCw } from "lucide-react";
import { cn } from "@/lib/cn";
import { useRuns, type RunSummary } from "@/lib/run-watch";
import { compact, money } from "@/lib/spend-calc";
import type { SystemCheck, SystemState, VaultNumbers } from "@/lib/control";

const DOT: Record<SystemState, string> = {
  ok: "bg-[hsl(var(--status-ok))] shadow-[0_0_8px_hsl(var(--status-ok)/0.7)]",
  warn: "bg-[hsl(var(--status-warn))]",
  down: "bg-[hsl(var(--status-err))]",
  unknown: "bg-[hsl(var(--fg-dim))]",
};
const STATE_WORD: Record<SystemState, string> = { ok: "ok", warn: "check", down: "down", unknown: "n/a" };

function elapsed(from: number, to: number): string {
  const s = Math.max(0, Math.round((to - from) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.round(h / 24)}d`;
}

const panel = "rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))]";

function ask(q: string) {
  window.location.assign(`/chat?q=${encodeURIComponent(q)}`);
}

export function ControlRoom({ token, agent }: { token: string; agent: string }) {
  const { runs } = useRuns(token);
  const [now, setNow] = useState(() => Date.now());
  const [sys, setSys] = useState<{ systems: SystemCheck[]; vault: VaultNumbers | null; at: number } | null>(null);
  const [spend, setSpend] = useState<{ cost: number; tokens: number; sessions: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const [q, setQ] = useState("");
  const [vq, setVq] = useState("");

  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(id); }, []);

  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const check = useCallback(async () => {
    setChecking(true);
    try {
      const r = await fetch("/api/control", { headers: auth, cache: "no-store" });
      if (r.ok) setSys(await r.json());
    } catch { /* keep the last sweep */ }
    finally { setChecking(false); }
  }, [auth]);
  useEffect(() => {
    void check();
    const id = setInterval(check, 60_000);
    fetch("/api/spend?days=7&summary=1", { headers: auth, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d?.totals && setSpend(d.totals)).catch(() => {});
    return () => clearInterval(id);
  }, [check, auth]);

  const running = runs.filter((r) => r.status === "running" && !r.asks);
  const waiting = runs.filter((r) => r.asks || r.approval);
  const recent = runs
    .filter((r) => r.status !== "running" && !r.asks && !r.approval && r.ended && now - r.ended < 24 * 3600_000)
    .sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0))
    .slice(0, 6);
  const down = sys?.systems.filter((s) => s.state === "down").length ?? 0;

  const status = [
    running.length ? `${running.length} working` : null,
    waiting.length ? `${waiting.length} waiting on you` : null,
    !running.length && !waiting.length ? "all quiet" : null,
    down ? `${down} system${down === 1 ? "" : "s"} down` : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className="space-y-4">
      {/* Conductor: the assistant at the top of the tree, with an inline ask box */}
      <section className={cn(panel, "hero-glow overflow-hidden p-4")} aria-label={`${agent}, conductor`}>
        <div className="flex flex-wrap items-start gap-4">
          <span aria-hidden className="grid h-12 w-12 shrink-0 place-items-center rounded-lg border border-[hsl(var(--accent-base)/0.5)] bg-[hsl(var(--accent-base)/0.1)]">
            <Orbit className="h-6 w-6 text-[hsl(var(--accent-base))]" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="kicker">AI head · conductor</p>
            <p className="font-display-title term-glow mt-0.5 text-2xl text-[hsl(var(--fg-primary))]">{agent}</p>
            <p className="mt-1 font-mono text-[11px] text-[hsl(var(--fg-dim))]">{status}</p>
          </div>
          <Link href="/chat" className="dense inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border-default))] px-2.5 py-1.5 text-xs text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--border-strong))] hover:text-[hsl(var(--fg-primary))]">
            Open Main <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>
        <form className="mt-3 flex items-center gap-2 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page)/0.6)] px-2.5 focus-within:border-[hsl(var(--accent-base)/0.6)]"
          onSubmit={(e) => { e.preventDefault(); if (q.trim()) ask(q.trim()); }}>
          <span aria-hidden className="font-mono text-xs text-[hsl(var(--accent-base))]">&gt;</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Ask ${agent}`} placeholder={`Ask ${agent}, it opens in Main…`}
            className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-[hsl(var(--fg-dim))]" />
          <button type="submit" disabled={!q.trim()} aria-label="Ask" className="dense rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))] disabled:opacity-40">
            <CornerDownLeft className="h-3.5 w-3.5" />
          </button>
        </form>
        <div className="dense mt-2 flex flex-wrap gap-1.5">
          {["What's running and what's stuck?", "What needs me today?", "Brief me"].map((s) => (
            <button key={s} type="button" onClick={() => ask(s)}
              className="rounded-full border border-[hsl(var(--border-default))] px-2.5 py-0.5 text-[11px] text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--accent-base)/0.6)] hover:text-[hsl(var(--fg-primary))]">{s}</button>
          ))}
        </div>
      </section>

      {/* Crew: every thread and project task that's live, waiting, or just finished */}
      <section aria-label="Crew">
        <div className="mb-2 flex items-baseline justify-between">
          <h2 className="kicker">Crew · running now</h2>
          <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">{running.length} working · {waiting.length} waiting · {recent.length} done today</span>
        </div>
        {!running.length && !waiting.length && !recent.length ? (
          <p className={cn(panel, "p-4 text-xs text-[hsl(var(--fg-dim))]")}>Nothing running. Ask for real work in Main and {agent} starts a thread for it.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {[...waiting, ...running, ...recent].map((r) => <CrewCard key={`${r.thread_id}:${r.started}`} r={r} now={now} />)}
          </div>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        {/* Systems: the Doctor */}
        <section className={cn(panel, "p-4")} aria-label="Systems">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="kicker">Systems · {sys ? `${sys.systems.filter((s) => s.state === "ok").length}/${sys.systems.length} live` : "checking"}</h2>
            <button type="button" onClick={() => void check()} aria-label="Check again" title="Check again"
              className="dense grid h-7 w-7 place-items-center rounded border border-[hsl(var(--border-default))] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
              <RefreshCw className={cn("h-3 w-3", checking && "animate-spin")} />
            </button>
          </div>
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {(sys?.systems ?? []).map((s) => {
              const body = (
                <>
                  <span aria-hidden className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", DOT[s.state])} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-medium text-[hsl(var(--fg-primary))]">{s.label}</span>
                      <span className="font-mono text-[9.5px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">{STATE_WORD[s.state]}</span>
                    </span>
                    <span className="block truncate font-mono text-[10.5px] text-[hsl(var(--fg-dim))]" title={s.detail}>{s.detail}</span>
                  </span>
                </>
              );
              const cls = "flex items-start gap-2 rounded-md border border-[hsl(var(--border-subtle))] px-2.5 py-2";
              return (
                <li key={s.id}>
                  {s.href ? <Link href={s.href} className={cn(cls, "dense hover:border-[hsl(var(--border-strong))]")}>{body}</Link> : <div className={cls}>{body}</div>}
                </li>
              );
            })}
            {!sys && Array.from({ length: 6 }).map((_, i) => <li key={i} className="h-[46px] animate-pulse rounded-md bg-[hsl(var(--bg-elevated)/0.5)]" />)}
          </ul>
          <Link href="/spend" className="dense mt-3 flex items-center justify-between rounded-md border border-[hsl(var(--border-subtle))] px-2.5 py-2 hover:border-[hsl(var(--border-strong))]">
            <span>
              <span className="kicker block">Spend · 7 days</span>
              <span className="font-mono text-[10.5px] text-[hsl(var(--fg-dim))]">{spend ? `${spend.sessions} sessions · ${compact(spend.tokens)} tokens` : "…"}</span>
            </span>
            <span className="data-callout text-[hsl(var(--status-warn))]">{spend ? money(spend.cost) : "…"}</span>
          </Link>
        </section>

        {/* Vault in numbers */}
        <section className={cn(panel, "p-4")} aria-label="Vault">
          <h2 className="kicker mb-1">Vault · the brain in numbers</h2>
          <form className="mt-2 flex items-center gap-2 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page)/0.6)] px-2.5 focus-within:border-[hsl(var(--accent-base)/0.6)]"
            onSubmit={(e) => { e.preventDefault(); if (vq.trim()) ask(`Search my vault: ${vq.trim()}`); }}>
            <input value={vq} onChange={(e) => setVq(e.target.value)} aria-label="Query the whole vault" placeholder="Query the whole vault…"
              className="min-w-0 flex-1 bg-transparent py-1.5 text-xs outline-none placeholder:text-[hsl(var(--fg-dim))]" />
            <CornerDownLeft aria-hidden className="h-3 w-3 text-[hsl(var(--fg-dim))]" />
          </form>
          {sys?.vault ? (
            <>
              <div className="dense mt-2 flex flex-wrap gap-1.5">
                <span className="kicker self-center">Try</span>
                {sys.vault.groups.slice(0, 4).map((g) => (
                  <button key={g.name} type="button" onClick={() => ask(`What's in my vault's ${g.name} notes, in brief?`)}
                    className="rounded-full border border-[hsl(var(--border-default))] px-2 py-0.5 text-[10.5px] text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--accent-base)/0.6)]">{g.name}</button>
                ))}
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2">
                {[["Notes", sys.vault.notes], ["Links", sys.vault.links], ["Groups", sys.vault.groups.length]].map(([k, v]) => (
                  <div key={k as string} className="rounded-md border border-[hsl(var(--border-subtle))] p-2">
                    <dt className="kicker">{k}</dt><dd className="data-callout mt-0.5">{compact(v as number)}</dd>
                  </div>
                ))}
              </dl>
              <h3 className="kicker mt-3 mb-1">Groups</h3>
              <ul className="space-y-1">
                {sys.vault.groups.slice(0, 5).map((g) => (
                  <li key={g.name} className="flex items-center gap-2 text-[11px]">
                    <span className="w-24 shrink-0 truncate text-[hsl(var(--fg-secondary))]">{g.name}</span>
                    <span className="h-[5px] flex-1 rounded-full bg-[hsl(var(--border-subtle))]">
                      <span className="block h-full rounded-full bg-[hsl(var(--accent-base)/0.7)]" style={{ width: `${(g.count / Math.max(1, sys.vault!.groups[0]?.count ?? 1)) * 100}%` }} />
                    </span>
                    <span className="w-8 text-right font-mono text-[hsl(var(--fg-dim))]">{g.count}</span>
                  </li>
                ))}
              </ul>
              <h3 className="kicker mt-3 mb-1">Most-linked notes</h3>
              <ul className="space-y-0.5">
                {sys.vault.hubs.slice(0, 5).map((h) => (
                  <li key={h.id}>
                    <Link href={`/graph?focus=${encodeURIComponent(h.id)}`} className="dense flex items-center justify-between gap-2 rounded px-1 py-0.5 text-[11px] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-elevated))]">
                      <span className="truncate">{h.title}</span><span className="font-mono text-[hsl(var(--fg-dim))]">{h.degree}↔</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="mt-3 text-xs text-[hsl(var(--fg-dim))]">{sys ? "Couldn't read the vault." : "Counting notes…"}</p>
          )}
        </section>
      </div>
    </div>
  );
}

function CrewCard({ r, now }: { r: RunSummary; now: number }) {
  const waiting = r.asks || r.approval;
  const state = waiting ? "waiting on you" : r.status === "running" ? "working" : r.status;
  const tone = waiting ? "text-[hsl(var(--status-warn))]" : r.status === "running" ? "text-[hsl(var(--status-ok))]" : r.status === "error" ? "text-[hsl(var(--status-err))]" : "text-[hsl(var(--fg-dim))]";
  const href = `/chat?thread=${encodeURIComponent(r.thread_id)}`;
  return (
    <Link href={href} className={cn(panel, "dense group block p-3 transition-colors hover:border-[hsl(var(--border-strong))]")}>
      <div className="flex items-center gap-2">
        {waiting ? <Hand className={cn("h-3.5 w-3.5 shrink-0", tone)} /> : r.status === "running" ? <Loader2 className={cn("h-3.5 w-3.5 shrink-0 animate-spin", tone)} /> : <span className={cn("h-2 w-2 shrink-0 rounded-full bg-current", tone)} />}
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[hsl(var(--fg-primary))]">{r.title || "Untitled thread"}</span>
        <ArrowUpRight className="h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))] opacity-0 transition-opacity group-hover:opacity-100" />
      </div>
      <p className="mt-1 line-clamp-2 min-h-[2.4em] text-[11px] leading-snug text-[hsl(var(--fg-dim))]">{r.doing || r.preview || r.error || "…"}</p>
      {r.plan && r.plan.total > 0 && (
        <div className="mt-1.5 h-[3px] rounded-full bg-[hsl(var(--border-subtle))]" role="progressbar" aria-valuemin={0} aria-valuemax={r.plan.total} aria-valuenow={r.plan.done} aria-label="Plan progress">
          <div className="h-full rounded-full bg-[hsl(var(--accent-base)/0.75)]" style={{ width: `${(r.plan.done / r.plan.total) * 100}%` }} />
        </div>
      )}
      <div className="mt-1.5 flex items-center gap-2 font-mono text-[10px] text-[hsl(var(--fg-dim))]">
        <span className={tone}>● {state}</span>
        <span>{elapsed(r.started, r.ended ?? now)}</span>
        {r.plan && r.plan.total > 0 && <span>{r.plan.done}/{r.plan.total}</span>}
        {r.project_name && <span className="ml-auto truncate rounded border border-[hsl(var(--border-default))] px-1">{r.project_name}</span>}
      </div>
    </Link>
  );
}
