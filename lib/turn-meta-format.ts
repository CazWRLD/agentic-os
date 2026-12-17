/**
 * The small "model · tokens · cost · time" line under a finished reply. Pure formatting, shared by
 * the server (lib/turn-meta.ts) and the reply footer (components/chat/turn-meta.tsx); tested in
 * scripts/test_redesign.mjs.
 */
export type TurnMeta = {
  model: string | null;
  /** Hermes' own estimate at list price (actual cost when the provider reported one). Null: not priced. */
  cost: number | null;
  /** Everything the run read and wrote, cache included. */
  tokens: number;
  /** First call to last activity, seconds. Null: unknown. */
  seconds: number | null;
};

export type SessionRow = {
  id: string;
  model: string | null;
  started_at: number | null;
  last_activity_at: number | null;
  ended_at: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  estimated_cost_usd: number | null;
  actual_cost_usd: number | null;
};

/** Hermes names each API run's session after the run (`run_<hex>`), so the ids double as keys. */
export const RUN_ID = /^run_[A-Za-z0-9]{6,64}$/;

export function metaFromRow(r: SessionRow): TurnMeta {
  const n = (v: number | null) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const end = r.ended_at ?? r.last_activity_at;
  const cost = typeof r.actual_cost_usd === "number" ? r.actual_cost_usd : typeof r.estimated_cost_usd === "number" ? r.estimated_cost_usd : null;
  return {
    model: r.model || null,
    cost,
    tokens: n(r.input_tokens) + n(r.output_tokens) + n(r.cache_read_tokens) + n(r.cache_write_tokens),
    seconds: r.started_at && end && end >= r.started_at ? Math.round(end - r.started_at) : null,
  };
}

/** claude-opus-5-5 -> opus-5.5, provider/name:tag -> name, everything else as is (trimmed). */
export function shortModel(m: string | null | undefined): string {
  if (!m) return "";
  let s = m.split("/").pop() ?? m;
  s = s.replace(/:free$/, "").replace(/^claude-/, "");
  s = s.replace(/-(\d+)-(\d+)$/, "-$1.$2");
  return s.length > 24 ? `${s.slice(0, 23)}…` : s;
}

export function fmtTokens(n: number): string {
  if (!n) return "0 tok";
  if (n < 1000) return `${n} tok`;
  if (n < 1e6) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k tok`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M tok`;
}

export function fmtCost(c: number | null): string {
  if (c === null) return "";
  if (c === 0) return "free";
  if (c < 0.01) return "<$0.01";
  return `$${c < 10 ? c.toFixed(2) : c.toFixed(1)}`;
}

export function fmtSeconds(s: number | null): string {
  if (s === null) return "";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** The footer's pieces, in order, leaving out what isn't known. */
export function metaParts(m: TurnMeta): string[] {
  return [shortModel(m.model), m.tokens ? fmtTokens(m.tokens) : "", fmtCost(m.cost), fmtSeconds(m.seconds)].filter(Boolean);
}
