/**
 * Fallback-tier status for the model-health banner. Pure (no I/O) so it can be tested with Node's
 * type stripping: scripts/test_fallback_tiers.mjs.
 *
 * scripts/fallback_tiers.py writes the cache (~/.hermes/agentic-os/fallback-status.json) from
 * `hermes fallback check --json`: one tier-labelled result per fallback_providers entry. Without the
 * cache a fallback whose credential can't be judged from the pool counts as "unknown" (maybe up);
 * with it, an entry Hermes reported as not ready is down, so the banner stops promising a fallback
 * that will just fail too.
 */

export type FallbackTier = "backup" | "burst" | "reserve";

export type FallbackStatusEntry = {
  provider: string;
  model: string;
  tier: FallbackTier;
  status: string;
  ready: boolean;
  error_class?: string | null;
  error?: string | null;
};

export type FallbackStatus = {
  checked_at: number; // unix seconds
  live: boolean;
  entries: FallbackStatusEntry[];
};

/** A check older than this no longer overrides the pool view: keys get renewed, windows reset. */
export const FALLBACK_STATUS_TTL_MS = 24 * 60 * 60 * 1000;

const TIER_LABEL: Record<FallbackTier, string> = {
  backup: "backup",
  burst: "burst",
  reserve: "reserve",
};

export function parseFallbackStatus(raw: unknown): FallbackStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<FallbackStatus>;
  if (typeof r.checked_at !== "number" || !Array.isArray(r.entries)) return null;
  const entries = r.entries.filter(
    (e): e is FallbackStatusEntry =>
      !!e && typeof e === "object" && typeof e.provider === "string" && typeof e.model === "string",
  );
  return { checked_at: r.checked_at, live: !!r.live, entries };
}

/** Plain-language reason for a not-ready entry, from Hermes' status code. */
export function reasonFor(e: FallbackStatusEntry): string {
  const s = (e.status || "").toLowerCase();
  if (s === "auth" || s === "live_auth") return `${e.provider} rejected its sign-in or key`;
  if (s === "live_billing" || s === "live_payment") return `${e.provider} is out of credits`;
  if (s === "live_rate_limit") return `${e.provider} is rate limiting`;
  if (s === "live_timeout") return `${e.provider} didn't answer in time`;
  if (s === "live_model_not_found" || s === "model_mismatch") return `${e.provider} doesn't serve ${e.model}`;
  if (s === "config") return `${e.provider} isn't configured`;
  return `${e.provider} failed its last check (${e.status || "unknown"})`;
}

type Health = {
  provider: string;
  model: string | null;
  role: "primary" | "fallback";
  state: "ok" | "down" | "unknown";
  reason?: string;
  fix?: string;
  tier?: FallbackTier;
};

/**
 * Overlay a fresh fallback check onto the pool-derived health list. Fallback i is matched to the
 * check entry with the same provider and model; the primary is never touched (the check doesn't
 * cover it). Returns a new array.
 */
export function overlayFallbackStatus<T extends Health>(
  providers: T[],
  status: FallbackStatus | null,
  now: number,
  fixCmd: string,
): T[] {
  if (!status || now - status.checked_at * 1000 > FALLBACK_STATUS_TTL_MS) return providers;
  const byKey = new Map(status.entries.map((e) => [`${e.provider.toLowerCase()}\u0000${e.model}`, e]));
  return providers.map((p) => {
    if (p.role !== "fallback") return p;
    const e = byKey.get(`${p.provider.toLowerCase()}\u0000${p.model ?? ""}`);
    if (!e) return p;
    if (e.ready) {
      // A static pass proves the route resolves, not that it answers: only a live pass upgrades to ok.
      return { ...p, tier: e.tier, state: status.live ? "ok" : p.state === "down" ? "down" : p.state };
    }
    return { ...p, tier: e.tier, state: "down", reason: `${reasonFor(e)}.`, fix: fixCmd };
  });
}

/** "backup down, burst 1/2 up" style line for the banner, or null without a usable check. */
export function tierSummary(status: FallbackStatus | null, now: number): string | null {
  if (!status || now - status.checked_at * 1000 > FALLBACK_STATUS_TTL_MS) return null;
  const order: FallbackTier[] = ["backup", "burst", "reserve"];
  const parts: string[] = [];
  for (const t of order) {
    const es = status.entries.filter((e) => e.tier === t);
    if (!es.length) continue;
    const up = es.filter((e) => e.ready).length;
    parts.push(up === 0 ? `${TIER_LABEL[t]} down` : `${TIER_LABEL[t]} ${up}/${es.length} up`);
  }
  return parts.length ? parts.join(", ") : null;
}
