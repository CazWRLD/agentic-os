"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/cn";
import { compact, money, type SpendReport } from "@/lib/spend-calc";

const SpendChart = dynamic(() => import("./spend-chart"), {
  ssr: false,
  loading: () => <div className="h-[220px] animate-pulse rounded-md bg-[hsl(var(--bg-elevated)/0.5)]" />,
});

const DAYS_KEY = "aos.spend.days";
const WINDOWS = [7, 30, 90] as const;
const REFRESH_MS = 5 * 60_000;
type Report = SpendReport & { profile: string; available: boolean };

/** Segmented control: bordered active state, arrow keys move between options. */
export function Segmented<T extends string | number>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="dense inline-flex rounded-md border border-[hsl(var(--border-default))] p-0.5"
      onKeyDown={(e) => {
        const i = options.findIndex((o) => o.value === value);
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const next = options[(i + (e.key === "ArrowRight" ? 1 : options.length - 1)) % options.length];
          onChange(next.value);
          (e.currentTarget.querySelector(`[data-v="${String(next.value)}"]`) as HTMLButtonElement | null)?.focus();
        }
      }}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} data-v={String(o.value)}
          tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}
          className={cn("rounded px-2.5 py-1 font-mono text-[11px] transition-colors",
            o.value === value ? "border border-[hsl(var(--accent-base)/0.6)] text-[hsl(var(--accent-base))]" : "border border-transparent text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0 border-l border-[hsl(var(--border-default))] pl-3 first:border-l-0 first:pl-0">
      <div className="kicker">{label}</div>
      <div className="data-callout mt-1 truncate">{value}</div>
      {sub && <div className="mt-0.5 truncate font-mono text-[10px] text-[hsl(var(--fg-dim))]">{sub}</div>}
    </div>
  );
}

const MODEL_DOTS = ["var(--accent-base)", "var(--status-warn)", "var(--status-info)", "var(--accent-glow)", "var(--status-err)", "var(--fg-secondary)"];

export function SpendView({ token }: { token: string }) {
  const [days, setDays] = useState<number>(30);
  const [mode, setMode] = useState<"cost" | "tokens">("cost");
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const saved = Number(localStorage.getItem(DAYS_KEY));
    if ((WINDOWS as readonly number[]).includes(saved)) setDays(saved);
  }, []);

  const load = useCallback(async (d: number) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/spend?days=${d}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setData(j as Report); setError(null);
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, [token]);

  useEffect(() => {
    void load(days);
    const id = setInterval(() => void load(days), REFRESH_MS);
    return () => clearInterval(id);
  }, [days, load]);

  const pick = (d: number) => { setDays(d); try { localStorage.setItem(DAYS_KEY, String(d)); } catch { /* not remembered */ } };
  const t = data?.totals;
  const maxSessionTokens = Math.max(1, ...(data?.sessions ?? []).map((s) => s.tokens));
  const range = data ? `${new Date(data.since).toLocaleDateString("en-US", { month: "short", day: "numeric" })} to today` : "";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-[11px] text-[hsl(var(--fg-dim))]">
          {data ? <>Updated {new Date(data.updated).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} · refreshes every 5 min · profile {data.profile}</> : "Reading the session log…"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Measure" value={mode} onChange={setMode} options={[{ value: "cost", label: "Cost" }, { value: "tokens", label: "Tokens" }]} />
          <Segmented label="Window" value={days} onChange={pick} options={WINDOWS.map((w) => ({ value: w, label: `${w}d` }))} />
          <button type="button" onClick={() => void load(days)} aria-label="Refresh now" title="Refresh now"
            className="dense grid h-8 w-8 place-items-center rounded-md border border-[hsl(var(--border-default))] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {error && <p role="alert" className="rounded-md border border-[hsl(var(--status-err)/0.4)] bg-[hsl(var(--status-err-dim))] px-3 py-2 text-xs text-[hsl(var(--status-err))]">{error}</p>}
      {data && !data.available && <p className="text-xs text-[hsl(var(--fg-dim))]">No Hermes session log found for this profile yet.</p>}

      <section className="rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-4">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="data-callout-lg term-glow">{t ? money(t.cost) : "…"}<span className="align-top text-[hsl(var(--fg-dim))]">*</span></div>
            <p className="mt-1 font-mono text-[10px] text-[hsl(var(--fg-dim))]">* at list price, estimated by Hermes · {range}</p>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px]">
            {(data?.sources ?? []).slice(0, 4).map((s) => (
              <span key={s.source} className="text-[hsl(var(--fg-secondary))]">{s.source} <span className="text-[hsl(var(--fg-dim))]">{money(s.cost)} · {s.sessions}</span></span>
            ))}
          </div>
        </div>
        {data ? <SpendChart daily={data.daily} mode={mode} /> : <div className="h-[220px]" />}
      </section>

      <section className="grid grid-cols-2 gap-4 rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-4 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label="Sessions" value={t ? compact(t.sessions) : "…"} />
        <Kpi label="Processed tokens" value={t ? compact(t.tokens) : "…"} />
        <Kpi label="Cache read" value={t ? compact(t.cacheRead) : "…"} sub={t ? `${Math.round(t.cacheShare * 100)}% of input` : undefined} />
        <Kpi label="Fresh input" value={t ? compact(t.input) : "…"} />
        <Kpi label="Cache writes" value={t ? compact(t.cacheWrite) : "…"} />
        <Kpi label="Output" value={t ? compact(t.output) : "…"} sub={t && t.reasoning ? `${compact(t.reasoning)} reasoning` : undefined} />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-4">
          <h2 className="kicker mb-2">Model · {data?.models.length ?? 0}</h2>
          <table className="w-full text-xs">
            <thead className="text-left font-mono text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">
              <tr><th className="pb-1.5 font-normal">Model</th><th className="pb-1.5 text-right font-normal">Cost</th><th className="pb-1.5 text-right font-normal">Share</th><th className="pb-1.5 text-right font-normal">Tokens</th></tr>
            </thead>
            <tbody>
              {(data?.models ?? []).slice(0, 12).map((m, i) => (
                <tr key={m.model} className="border-t border-[hsl(var(--border-subtle))]">
                  <td className="max-w-[14rem] truncate py-1.5 pr-2 font-mono text-[11px] text-[hsl(var(--fg-secondary))]" title={m.model}>
                    <span aria-hidden className="mr-2 inline-block h-2 w-2 rounded-full align-middle" style={{ background: `hsl(${MODEL_DOTS[i % MODEL_DOTS.length]})` }} />
                    {m.model}{m.free && <span className="ml-1.5 text-[hsl(var(--fg-dim))]">free/local</span>}
                  </td>
                  <td className="py-1.5 text-right font-mono">{money(m.cost)}</td>
                  <td className="py-1.5 text-right font-mono text-[hsl(var(--fg-dim))]">{Math.round(m.share * 100)}%</td>
                  <td className="py-1.5 text-right font-mono text-[hsl(var(--fg-dim))]">{compact(m.tokens)}</td>
                </tr>
              ))}
              {t && (
                <tr className="border-t border-[hsl(var(--border-strong))] font-medium">
                  <td className="py-1.5">Total</td><td className="py-1.5 text-right font-mono">{money(t.cost)}</td><td className="py-1.5 text-right font-mono">100%</td><td className="py-1.5 text-right font-mono">{compact(t.tokens)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        <section className="rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-4">
          <h2 className="kicker mb-2">Costliest sessions</h2>
          <ul className="space-y-1.5">
            {(data?.sessions ?? []).map((s) => (
              <li key={`${s.started}-${s.title}`} className="text-xs">
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-secondary))]" title={`${s.title} · ${s.model} · ${new Date(s.started).toLocaleString()}`}>{s.title}</span>
                  <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--fg-dim))]">{compact(s.tokens)}</span>
                  <span className="w-14 shrink-0 text-right font-mono">{money(s.cost)}</span>
                </div>
                <div className="mt-0.5 h-[3px] rounded-full bg-[hsl(var(--border-subtle))]">
                  <div className="h-full rounded-full bg-[hsl(var(--accent-base)/0.7)]" style={{ width: `${Math.max(2, (s.tokens / maxSessionTokens) * 100)}%` }} />
                </div>
              </li>
            ))}
            {data && !data.sessions.length && <li className="text-xs text-[hsl(var(--fg-dim))]">No sessions in this window.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
