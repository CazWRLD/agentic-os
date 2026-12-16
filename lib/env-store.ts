/**
 * The Hermes profile's .env, written safely (server-side only).
 *
 *   - Every write first copies the file to <profile>/backups/env/env.<time>.<reason> (newest 60 kept).
 *   - A write changes one key. verifyEnvChange() checks the planned file before writing and the file
 *     on disk after; if anything else moved (a key name gone, a comment changed) the save is refused,
 *     or, after the fact, the backup is put straight back.
 *   - A guard remembers which key NAMES the file had. When names disappear (a hand cleanup that took
 *     too much), the Backups page says which, and restores the newest copy that still has them.
 *
 * Values never leave this module except as maskSecret() output.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hermesHome, profileName } from "./hermes-profile";
import { envNames, envValue, maskSecret, namesLost, setEnvKey, verifyEnvChange, ENV_NAME } from "./env-file";

export const KEEP_ENV_BACKUPS = 60;
const BACKUP_ID = /^env\.(\d{8}-\d{6}-\d{3})\.([a-z0-9-]{1,40})$/;

export const envPath = () => join(hermesHome(), ".env");
const backupDir = () => process.env.AGENTIC_OS_ENV_BACKUPS_DIR ?? join(hermesHome(), "backups", "env");
const guardFile = () =>
  join(process.env.AGENTIC_OS_HOME ?? join(homedir(), ".hermes", "agentic-os"), "env-guard", `${profileName().replace(/[^\w.-]/g, "_")}.json`);

export function readEnvText(): string {
  try {
    return readFileSync(envPath(), "utf8");
  } catch {
    return "";
  }
}

function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

function atOf(id: string): number {
  const m = id.match(BACKUP_ID);
  if (!m) return 0;
  const s = m[1];
  return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15), +s.slice(16, 19)).getTime();
}

function replaceFile(path: string, data: string): void {
  const tmp = `${path}.aos.tmp`;
  writeFileSync(tmp, data, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, path);
}

function backupIds(): string[] {
  try {
    return readdirSync(backupDir()).filter((f) => BACKUP_ID.test(f)).sort().reverse();
  } catch {
    return [];
  }
}

/** Copy `text` (the file as it is now) aside. Returns the backup id. */
export function backupEnv(text: string, reason: string): string {
  const dir = backupDir();
  mkdirSync(dir, { recursive: true });
  let id = `env.${stamp()}.${reason.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40) || "manual"}`;
  while (existsSync(join(dir, id))) id = `env.${stamp(new Date(Date.now() + 1))}.${id.split(".").pop()}`;
  writeFileSync(join(dir, id), text, { encoding: "utf8", mode: 0o600 });
  for (const old of backupIds().slice(KEEP_ENV_BACKUPS)) {
    try { unlinkSync(join(dir, old)); } catch { /* in use: next time */ }
  }
  return id;
}

export type EnvBackup = {
  id: string;
  at: number;
  reason: string;
  keys: number;
  /** Restoring it would bring these key names back. */
  restores: string[];
  /** Restoring it would remove these key names (added since). */
  removes: string[];
  /** Keys whose value differs from now (names only). */
  changed: string[];
};

function describe(id: string, now: string): EnvBackup | null {
  try {
    const text = readFileSync(join(backupDir(), id), "utf8");
    const before = new Set(envNames(text));
    const cur = new Set(envNames(now));
    return {
      id, at: atOf(id), reason: id.match(BACKUP_ID)?.[2] ?? "",
      keys: before.size,
      restores: [...before].filter((n) => !cur.has(n)),
      removes: [...cur].filter((n) => !before.has(n)),
      changed: [...before].filter((n) => cur.has(n) && envValue(text, n) !== envValue(now, n)),
    };
  } catch {
    return null;
  }
}

export function listEnvBackups(limit = 20): EnvBackup[] {
  const now = readEnvText();
  return backupIds().slice(0, limit).map((id) => describe(id, now)).filter((b): b is EnvBackup => !!b);
}

// --------------------------------------------------------------------------
// Writes
// --------------------------------------------------------------------------

export type WriteResult = { ok: true; backup: string; masked: string } | { ok: false; error: string };

let chain: Promise<unknown> = Promise.resolve();
/** One .env write at a time in this server. */
function serial<T>(fn: () => T): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

/** Set one key. Refuses when anything other than that key would change. Never logs the value. */
export function writeEnvKey(name: string, value: string, reason: string): Promise<WriteResult> {
  return serial((): WriteResult => {
    if (!ENV_NAME.test(name)) return { ok: false, error: `"${name}" isn't a valid setting name.` };
    const path = envPath();
    const before = readEnvText();
    let after: string;
    try {
      after = setEnvKey(before, name, value);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
    const planned = verifyEnvChange(before, after, name, value);
    if (!planned.ok) return { ok: false, error: `Not saved: ${planned.reason}` };
    const backup = backupEnv(before, reason); // e.g. "openrouter-signin", "gemini-key"
    if (readEnvText() !== before) return { ok: false, error: "The settings file changed while saving (another program wrote to it). Nothing was saved; try again." };
    replaceFile(path, after);
    const onDisk = readEnvText();
    const done = verifyEnvChange(before, onDisk, name, value);
    if (!done.ok) {
      replaceFile(path, before); // put it back exactly as it was
      return { ok: false, error: `The save didn't come out right (${done.reason}), so the file was put back as it was.` };
    }
    rememberNames(onDisk, { written: name }); // keeps any names already missing, so their warning stays
    return { ok: true, backup, masked: maskSecret(value) };
  });
}

/** Put a backup back. The file it replaces is backed up first. */
export function restoreEnvBackup(id: string): Promise<{ ok: true; saved: string; restored: EnvBackup } | { ok: false; error: string }> {
  return serial(() => {
    if (!BACKUP_ID.test(id)) return { ok: false as const, error: "Unknown backup." };
    const src = join(backupDir(), id);
    if (!existsSync(src)) return { ok: false as const, error: "That backup is gone." };
    const text = readFileSync(src, "utf8");
    if (!envNames(text).length) return { ok: false as const, error: "That backup has no settings in it, so it wasn't restored." };
    const now = readEnvText();
    const info = describe(id, now)!;
    const saved = backupEnv(now, "before-restore");
    replaceFile(envPath(), text);
    if (readEnvText() !== text) return { ok: false as const, error: `The restore didn't write cleanly. The file from before is backup ${saved}.` };
    rememberNames(text, { written: "(restore)", exact: true });
    return { ok: true as const, saved, restored: info };
  });
}

// --------------------------------------------------------------------------
// Name guard
// --------------------------------------------------------------------------

type GuardRecord = { names: string[]; at: number; written_at?: number; written?: string };

function readGuard(): GuardRecord | null {
  try {
    return JSON.parse(readFileSync(guardFile(), "utf8")) as GuardRecord;
  } catch {
    return null;
  }
}

function rememberNames(text: string, opts: { written?: string; exact?: boolean } = {}): void {
  try {
    const prev = readGuard();
    const now = envNames(text);
    // A key write must not quietly accept names that were already missing: keep them in the record.
    const names = opts.written && !opts.exact && prev ? [...prev.names, ...now] : now;
    const rec: GuardRecord = {
      names: [...new Set(names)],
      at: Date.now(),
      written_at: opts.written ? Date.now() : prev?.written_at,
      written: opts.written ?? prev?.written,
    };
    mkdirSync(join(guardFile(), ".."), { recursive: true });
    replaceFile(guardFile(), JSON.stringify(rec));
  } catch {
    /* best effort */
  }
}

export type EnvGuard = {
  state: "ok" | "lost" | "missing";
  /** Key names the file had last time and doesn't now. */
  lost: string[];
  since?: number;
  /** Newest backup that still has every lost name. */
  restoreId?: string;
  /** When the Console last wrote a key (ms), and which. */
  writtenAt?: number;
  written?: string;
  keys: number;
};

let seen: { mtime: number; size: number } | null = null;

/**
 * Compare the file's key names with last time. A loss is reported (not recorded) until it is
 * restored or accepted. A new healthy version gets a backup, so there's always a copy to go back to.
 */
export function envGuard(): EnvGuard {
  const path = envPath();
  const prev = readGuard();
  if (!existsSync(path)) {
    return { state: prev?.names.length ? "lost" : "missing", lost: prev?.names ?? [], since: prev?.at, restoreId: prev?.names.length ? restoreFor(prev.names) : undefined, keys: 0 };
  }
  const text = readEnvText();
  const names = [...new Set(envNames(text))];
  const lost = prev ? namesLost(prev.names, names) : [];
  if (lost.length) {
    return { state: "lost", lost, since: prev?.at, restoreId: restoreFor(lost), writtenAt: prev?.written_at, written: prev?.written, keys: names.length };
  }
  try {
    const st = statSync(path);
    if (!seen || seen.mtime !== st.mtimeMs || seen.size !== st.size) {
      const newest = backupIds()[0];
      const same = newest ? readFileSync(join(backupDir(), newest), "utf8") === text : false;
      if (!same && names.length) backupEnv(text, "seen");
      seen = { mtime: st.mtimeMs, size: st.size };
    }
  } catch { /* mid-write: next look */ }
  if (!prev || prev.names.join("\n") !== names.join("\n")) rememberNames(text);
  const g = readGuard();
  return { state: "ok", lost: [], writtenAt: g?.written_at, written: g?.written, keys: names.length };
}

function restoreFor(lost: string[]): string | undefined {
  for (const id of backupIds()) {
    try {
      const have = new Set(envNames(readFileSync(join(backupDir(), id), "utf8")));
      if (lost.every((n) => have.has(n))) return id;
    } catch { /* skip */ }
  }
  return undefined;
}

/** The names went away on purpose: stop warning. */
export function acceptEnvNames(): void {
  rememberNames(readEnvText(), { exact: true });
}
