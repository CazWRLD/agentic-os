/**
 * Update / Restart Celeste (Hermes) from the Console.
 *
 * The Console never stops or updates Hermes itself: the Agentic OS tray app
 * (scripts/agentic_os.py) owns Hermes and is its watchdog, so it runs the job
 * and nothing fights it. The Console drops a request file and reads progress:
 *
 *   ~/.hermes/agentic-os/requests/<id>.json   { id, action, port }    (Console writes)
 *   ~/.hermes/agentic-os/hermes-job.json      steps, state, message    (tray writes)
 *   ~/.hermes/agentic-os/tray-heartbeat.json  { at, port, job_active } (tray writes every 2 s)
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { getConfig } from "./config";

const DIR = join(homedir(), ".hermes", "agentic-os");

export type CelesteAction = "check" | "restart" | "update";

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
};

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
  if (!job) return null;
  // A tray app that died mid-job leaves "running" behind: don't show that forever.
  if (job.state === "running" && !trayAlive()) {
    return { ...job, state: "failed", message: "The Agentic OS app stopped while this was running.", fix: "Open Agentic OS from the Start menu and try again." };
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
