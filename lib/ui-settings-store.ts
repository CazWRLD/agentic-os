/** Server side of lib/ui-settings.ts: the saved copy on disk. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SYNCED } from "./ui-settings";

const DIR = join(homedir(), ".hermes", "agentic-os");
const FILE = join(DIR, "ui-settings.json");
const MAX_VALUE = 64 * 1024;

export type SavedUiSettings = { values: Record<string, string>; saved_at: number | null };

export function readUiSettings(): SavedUiSettings {
  try {
    const raw = JSON.parse(readFileSync(FILE, "utf8")) as Partial<SavedUiSettings>;
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.values ?? {})) if (SYNCED.has(k) && typeof v === "string") values[k] = v;
    return { values, saved_at: typeof raw.saved_at === "number" ? raw.saved_at : null };
  } catch {
    return { values: {}, saved_at: null };
  }
}

/** Merge in the given keys (null removes one); unknown keys and oversized values are ignored. */
export function saveUiSettings(patch: Record<string, string | null>): SavedUiSettings {
  const cur = readUiSettings();
  for (const [k, v] of Object.entries(patch)) {
    if (!SYNCED.has(k)) continue;
    if (v === null) delete cur.values[k];
    else if (typeof v === "string" && v.length <= MAX_VALUE) cur.values[k] = v;
  }
  const next = { values: cur.values, saved_at: Date.now() };
  mkdirSync(DIR, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 1));
  renameSync(tmp, FILE);
  return next;
}
