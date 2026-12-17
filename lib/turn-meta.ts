/**
 * Server side of the reply footer: looks runs up in the active Hermes profile's session log
 * (state.db, opened read-only). Each API run is its own session, keyed by the run id.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { hermesHome } from "./hermes-profile";
import { metaFromRow, RUN_ID, type SessionRow, type TurnMeta } from "./turn-meta-format";

const cache = new Map<string, TurnMeta>();

export function stateDbPath(): string {
  return process.env.AGENTIC_OS_STATE_DB || join(hermesHome(), "state.db");
}

/** Finished runs never change, so a found run is cached for the Console's life. Unknown ids are left out. */
export function readTurnMeta(ids: string[]): Record<string, TurnMeta> {
  const want = [...new Set(ids.filter((id) => RUN_ID.test(id)))].slice(0, 200);
  const out: Record<string, TurnMeta> = {};
  const missing = want.filter((id) => { const hit = cache.get(id); if (hit) out[id] = hit; return !hit; });
  const path = stateDbPath();
  if (!missing.length || !existsSync(path)) return out;
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    db.pragma("busy_timeout = 1500");
    const rows = db.prepare(
      `SELECT id, model, started_at, last_activity_at, ended_at, input_tokens, output_tokens, cache_read_tokens,
              cache_write_tokens, estimated_cost_usd, actual_cost_usd
         FROM sessions WHERE id IN (${missing.map(() => "?").join(",")})`,
    ).all(...missing) as SessionRow[];
    for (const r of rows) {
      const m = metaFromRow(r);
      out[r.id] = m;
      // A run still going keeps counting: cache only what has settled.
      if (r.ended_at || (r.last_activity_at && Date.now() / 1000 - r.last_activity_at > 120)) cache.set(r.id, m);
    }
  } finally {
    db.close();
  }
  return out;
}
