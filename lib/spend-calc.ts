/**
 * Spend from Hermes' own session log (reel 1's "Usage" sheet): pure aggregation, no I/O, so
 * scripts/test_spend.mjs can run it under plain Node. lib/spend.ts feeds it rows from state.db.
 *
 * Costs are Hermes' estimates at list price (actual_cost_usd when the provider reported one);
 * a subscription or a local model can make the real bill lower than this.
 */

export type SessionCostRow = {
  title: string | null;
  model: string | null;
  source: string | null;
  started_at: number; // unix seconds
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  reasoning_tokens: number | null;
  estimated_cost_usd: number | null;
  actual_cost_usd: number | null;
};

export type SpendTotals = {
  cost: number;
  sessions: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  tokens: number;
  /** Share of input that came from the prompt cache, 0..1. */
  cacheShare: number;
};
export type SpendDay = { day: string; cost: number; tokens: number; sessions: number; top: { model: string; cost: number }[] };
export type SpendModel = { model: string; cost: number; share: number; tokens: number; sessions: number; free: boolean };
export type SpendSession = { title: string; model: string; cost: number; tokens: number; started: number; source: string };
export type SpendSource = { source: string; cost: number; sessions: number };

export type SpendReport = {
  days: number;
  since: number; // unix ms, start of the first day
  updated: number; // unix ms
  totals: SpendTotals;
  daily: SpendDay[];
  models: SpendModel[];
  sessions: SpendSession[];
  sources: SpendSource[];
};

const n = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
export const rowCost = (r: SessionCostRow) => (r.actual_cost_usd != null && r.actual_cost_usd > 0 ? r.actual_cost_usd : n(r.estimated_cost_usd));
export const rowTokens = (r: SessionCostRow) => n(r.input_tokens) + n(r.output_tokens) + n(r.cache_read_tokens) + n(r.cache_write_tokens);

/** Local calendar day, YYYY-MM-DD. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Midnight (local) `days - 1` days before `now`: the window is today plus the days before it. */
export function windowStart(days: number, now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (days - 1));
  return d.getTime();
}

const round = (v: number, p = 4) => Math.round(v * 10 ** p) / 10 ** p;

export function buildSpend(rows: SessionCostRow[], days: number, now = Date.now(), topSessions = 12): SpendReport {
  const since = windowStart(days, now);
  const inWin = rows.filter((r) => r.started_at * 1000 >= since && r.started_at * 1000 <= now + 60_000);

  const totals: SpendTotals = { cost: 0, sessions: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, tokens: 0, cacheShare: 0 };
  const byDay = new Map<string, { cost: number; tokens: number; sessions: number; models: Map<string, number> }>();
  const byModel = new Map<string, SpendModel>();
  const bySource = new Map<string, SpendSource>();

  // Every day in the window, so the chart has no gaps.
  for (let t = since, i = 0; i < days; i++) {
    byDay.set(dayKey(t), { cost: 0, tokens: 0, sessions: 0, models: new Map() });
    const d = new Date(t); d.setDate(d.getDate() + 1); t = d.getTime();
  }

  for (const r of inWin) {
    const cost = rowCost(r);
    const tokens = rowTokens(r);
    const model = (r.model ?? "").trim() || "unknown";
    totals.cost += cost;
    totals.sessions += 1;
    totals.input += n(r.input_tokens);
    totals.output += n(r.output_tokens);
    totals.cacheRead += n(r.cache_read_tokens);
    totals.cacheWrite += n(r.cache_write_tokens);
    totals.reasoning += n(r.reasoning_tokens);
    totals.tokens += tokens;

    const day = byDay.get(dayKey(r.started_at * 1000));
    if (day) {
      day.cost += cost; day.tokens += tokens; day.sessions += 1;
      day.models.set(model, (day.models.get(model) ?? 0) + cost);
    }
    const m = byModel.get(model) ?? { model, cost: 0, share: 0, tokens: 0, sessions: 0, free: true };
    m.cost += cost; m.tokens += tokens; m.sessions += 1; if (cost > 0) m.free = false;
    byModel.set(model, m);
    const source = r.source || "unknown";
    const s = bySource.get(source) ?? { source, cost: 0, sessions: 0 };
    s.cost += cost; s.sessions += 1;
    bySource.set(source, s);
  }

  const inputSide = totals.input + totals.cacheRead + totals.cacheWrite;
  totals.cacheShare = inputSide ? round(totals.cacheRead / inputSide, 4) : 0;
  totals.cost = round(totals.cost);

  const models = [...byModel.values()]
    .map((m) => ({ ...m, cost: round(m.cost), share: totals.cost ? round(m.cost / totals.cost, 4) : 0 }))
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);

  const sessions = inWin
    .map((r) => ({ title: (r.title ?? "").trim() || "Untitled session", model: (r.model ?? "").trim() || "unknown", cost: round(rowCost(r)), tokens: rowTokens(r), started: Math.round(r.started_at * 1000), source: r.source || "unknown" }))
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
    .slice(0, topSessions);

  const daily = [...byDay.entries()].map(([day, d]) => ({
    day,
    cost: round(d.cost),
    tokens: d.tokens,
    sessions: d.sessions,
    top: [...d.models.entries()].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([model, cost]) => ({ model, cost: round(cost) })),
  }));

  const sources = [...bySource.values()].map((s) => ({ ...s, cost: round(s.cost) })).sort((a, b) => b.cost - a.cost);
  return { days, since, updated: now, totals, daily, models, sessions, sources };
}

/** "$1,234" over $100, "$12.34" under, "$0.0042" for tiny amounts. */
export function money(v: number): string {
  if (v >= 100) return `$${Math.round(v).toLocaleString("en-US")}`;
  if (v >= 0.01 || v === 0) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(4)}`;
}

/** 13.4B, 254.4M, 67.2K, 950. */
export function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}
