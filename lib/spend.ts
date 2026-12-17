/**
 * Server side of the Spend page: reads the active Hermes profile's session log (state.db,
 * read-only) and hands the rows to lib/spend-calc.ts. Cached for a minute per window.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { hermesHome, profileName } from "./hermes-profile";
import { buildSpend, windowStart, type SessionCostRow, type SpendReport } from "./spend-calc";

export const SPEND_WINDOWS = [7, 30, 90] as const;
const TTL_MS = 60_000;
const cache = new Map<number, { at: number; report: SpendReport & { profile: string } }>();

export function stateDbPath(): string {
  return process.env.AGENTIC_OS_STATE_DB || join(hermesHome(), "state.db");
}

export function readSpend(days: number): SpendReport & { profile: string; available: boolean } {
  const hit = cache.get(days);
  if (hit && Date.now() - hit.at < TTL_MS) return { ...hit.report, available: true };
  const path = stateDbPath();
  const now = Date.now();
  if (!existsSync(path)) return { ...buildSpend([], days, now), profile: profileName(), available: false };

  const db = new Database(path, { readonly: true, fileMustExist: true });
  let rows: SessionCostRow[];
  try {
    db.pragma("busy_timeout = 2000");
    rows = db.prepare(
      `SELECT title, model, source, started_at, input_tokens, output_tokens, cache_read_tokens,
              cache_write_tokens, reasoning_tokens, estimated_cost_usd, actual_cost_usd
         FROM sessions WHERE started_at >= ?`,
    ).all(windowStart(days, now) / 1000) as SessionCostRow[];
  } finally {
    db.close();
  }
  const report = { ...buildSpend(rows, days, now), profile: profileName() };
  cache.set(days, { at: now, report });
  return { ...report, available: true };
}
