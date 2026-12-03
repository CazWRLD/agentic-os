/**
 * Update / Restart Celeste (Hermes) from the Console.
 *
 * The Console never stops or updates Hermes itself: the Dark Horses tray app
 * (scripts/agentic_os.py) owns Hermes and is its watchdog, so it runs the job
 * and nothing fights it. The Console drops a request file and reads progress:
 *
 *   ~/.hermes/agentic-os/requests/<id>.json   { id, action, port }    (Console writes)
 *   ~/.hermes/agentic-os/hermes-job.json      steps, state, message    (tray writes)
 *   ~/.hermes/agentic-os/tray-heartbeat.json  { at, port, job_active } (tray writes every 2 s)
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { getConfig } from "./config";

const DIR = join(homedir(), ".hermes", "agentic-os");

export type CelesteAction = "check" | "restart" | "update" | "rollback";

export type CelesteJob = {
  id: string;
  action: CelesteAction;
  state: "running" | "done" | "failed" | "rolled_back";
  started: number;
  ended?: number;
  steps: Array<{ name: string; state: "running" | "done" | "failed"; at: number }>;
  message: string;
  fix?: string | null;
  detail?: string;
  from_version?: string;
  to_version?: string;
  current?: string;
  available?: boolean | null;
  backup?: string;
  log?: string;
  behind?: number | null;
  latest?: string | null;
  whats_new?: string[];
  via?: "updater";
  folder?: string;
};

/** The last "is a Celeste update out?" answer (the tray checks twice a day, and on Check for update).
 *  wait_until: a brand-new release waits this long before the overnight install takes it. */
export type UpdateCheck = {
  at: number; current: string; available: boolean | null; behind: number | null; latest: string | null;
  first_seen?: number; wait_until?: number;
};

/** How Celeste updates (updater-settings.json; the tray reads it). */
export type UpdaterSettings = { wait_days: number; overnight: boolean; night_from: number; night_to: number };
const SETTINGS_DEFAULTS: UpdaterSettings = { wait_days: 3, overnight: false, night_from: 2, night_to: 5 };

export function updaterSettings(): UpdaterSettings {
  return { ...SETTINGS_DEFAULTS, ...(readJson<Partial<UpdaterSettings>>("updater-settings.json") ?? {}) };
}

export function saveUpdaterSettings(patch: Partial<UpdaterSettings>): UpdaterSettings {
  const cur = { ...(readJson<Record<string, unknown>>("updater-settings.json") ?? {}), ...updaterSettings() };
  if (typeof patch.wait_days === "number" && patch.wait_days >= 0 && patch.wait_days <= 30) cur.wait_days = Math.round(patch.wait_days);
  if (typeof patch.overnight === "boolean") cur.overnight = patch.overnight;
  mkdirSync(DIR, { recursive: true });
  const tmp = join(DIR, "updater-settings.tmp");
  writeFileSync(tmp, JSON.stringify(cur, null, 1));
  renameSync(tmp, join(DIR, "updater-settings.json"));
  return updaterSettings();
}

/** Side-by-side versions (hermes-versions.json, written by the updater): is there one to go back to? */
export function versions(): { current: string | null; previous: string | null } {
  const v = readJson<{ current?: string; previous?: string }>("hermes-versions.json");
  const name = (p?: string) => (p ? p.split(/[\\/]/).pop() ?? null : null);
  return {
    current: name(v?.current),
    previous: v?.previous && existsSync(v.previous) && v.previous !== v.current ? name(v.previous) : null,
  };
}

export function lastUpdateCheck(): UpdateCheck | null {
  try {
    return JSON.parse(readFileSync(join(DIR, "hermes-update-check.json"), "utf8")) as UpdateCheck;
  } catch {
    return null;
  }
}

function readJson<T>(name: string): T | null {
  try {
    return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
  } catch {
    return null;
  }
}

/** Is the tray app running for this Console's port? */
export function trayAlive(): boolean {
  const hb = readJson<{ at: number; port: number }>("tray-heartbeat.json");
  return !!hb && hb.port === getConfig().port && Date.now() / 1000 - hb.at < 20;
}

export function currentJob(): CelesteJob | null {
  const job = readJson<CelesteJob>("hermes-job.json");
  if (!job || !job.id || !Array.isArray(job.steps)) return null; // missing, or not a job record
  // A tray app that died mid-job leaves "running" behind: don't show that forever.
  // The updater closes the tray on purpose and reports on its own.
  if (job.state === "running" && job.via !== "updater" && !trayAlive()) {
    return { ...job, state: "failed", message: "The Dark Horses app stopped while this was running.", fix: "Open Dark Horses from the Start menu and try again." };
  }
  if (job.state === "running" && job.via === "updater" && Date.now() / 1000 - job.started > 2 * 3600) {
    return { ...job, state: "failed", message: "The updater stopped without finishing.", fix: "Check hermes-update.log, then try Update again." };
  }
  return job;
}

export function jobRunning(): boolean {
  const job = currentJob();
  return !!job && job.state === "running";
}

export function requestJob(action: CelesteAction): string {
  const id = `${Date.now()}-${randomBytes(3).toString("hex")}`;
  const dir = join(DIR, "requests");
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${id}.tmp`);
  writeFileSync(tmp, JSON.stringify({ id, action, port: getConfig().port, at: Date.now() }));
  renameSync(tmp, join(dir, `${id}.json`));
  return id;
}
