/**
 * Keeps the assistant's Hermes settings (<profile>/config.yaml) recoverable.
 *
 * Every healthy version is copied to ~/.hermes/agentic-os/config-backups/<profile>/ when it
 * changes (newest 30 kept). Hermes keeps its own copies too, but counts any file that parses as
 * good, so a gutted one pushes the real ones out. Here a version that lost major sections
 * compared with the last good copy is never kept: the Console shows a banner that puts the last
 * good copy back in one click, or accepts the new file as it is.
 *
 * Server-side only. Nothing from the file itself ever leaves this module, only section names.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import matter from "gray-matter";
import { hermesHome, profileName } from "./hermes-profile";

const ROOT = process.env.AGENTIC_OS_CONFIG_BACKUPS_DIR ?? join(homedir(), ".hermes", "agentic-os", "config-backups");
export const KEEP = 30;
/** Losing any one of these is damage. Losing this many of the others at once is too. */
const CORE = ["model", "model_aliases", "providers", "fallback_providers", "mcp_servers", "approvals"];
const MANY = 4;

export type ConfigGuard = {
  state: "ok" | "damaged" | "unknown";
  /** Section names the file lost, or [] when it can't be read at all. */
  missing: string[];
  summary?: string;
  /** When the copy a restore would put back was taken. */
  lastGood?: number;
};

type Sections = Record<string, unknown>;

function parse(raw: string): Sections | null {
  if (!raw.trim()) return null;
  try {
    const d = matter(`---\n${raw}\n---\n`, {}).data;
    return d && typeof d === "object" && Object.keys(d).length ? (d as Sections) : null;
  } catch {
    return null;
  }
}

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === "object" && Object.keys(v as object).length === 0);

/** What `now` lost compared with `good`: section names, worst first; null when nothing that matters. */
export function lostSections(good: Sections, now: Sections): string[] | null {
  const gone = Object.keys(good).filter((k) => filled(good[k]) && !filled(now[k]));
  const core = CORE.filter((k) => gone.includes(k));
  return core.length || gone.length >= MANY ? [...core, ...gone.filter((k) => !core.includes(k))] : null;
}

const dirFor = () => join(ROOT, profileName().replace(/[^\w.-]/g, "_"));
const livePath = () => join(hermesHome(), "config.yaml");
const COPY = /^config\.yaml\.(\d+)$/;

function copies(dir: string): { path: string; at: number }[] {
  try {
    return readdirSync(dir).map((f) => ({ path: join(dir, f), at: Number(f.match(COPY)?.[1] ?? 0) })).filter((c) => c.at).sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

function replaceFile(path: string, data: Buffer): void {
  const tmp = `${path}.guard.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

function keep(dir: string, data: Buffer): void {
  mkdirSync(dir, { recursive: true });
  const newest = copies(dir)[0];
  replaceFile(join(dir, `config.yaml.${Math.max(Date.now(), (newest?.at ?? 0) + 1)}`), data);
  for (const old of copies(dir).slice(KEEP)) unlinkSync(old.path);
}

let seen: { path: string; mtime: number; size: number; result: ConfigGuard } | null = null;

/** Look at the live file: copy it if it's a new healthy version, say what's missing if it isn't. */
export function checkConfig(): ConfigGuard {
  const path = livePath();
  const dir = dirFor();
  try {
    const st = existsSync(path) ? statSync(path) : null;
    if (st && seen && seen.path === path && seen.mtime === st.mtimeMs && seen.size === st.size) return seen.result;
    const good = copies(dir)[0];
    if (!st && !good) return { state: "unknown", missing: [] };
    const data = st ? readFileSync(path) : Buffer.alloc(0);
    const now = parse(data.toString("utf8"));
    const before = good ? parse(readFileSync(good.path, "utf8")) : null;
    let result: ConfigGuard;
    if (!now) {
      result = { state: good ? "damaged" : "unknown", missing: [], lastGood: good?.at, summary: "Celeste's settings file is empty or can't be read." };
    } else {
      const lost = before ? lostSections(before, now) : null;
      if (lost) {
        const names = lost.slice(0, 4).map((k) => k.replaceAll("_", " ").replace("mcp", "MCP")).join(", ");
        result = {
          state: "damaged", missing: lost, lastGood: good!.at,
          summary: `Celeste's settings lost ${lost.length} section${lost.length === 1 ? "" : "s"}: ${names}${lost.length > 4 ? ` and ${lost.length - 4} more` : ""}.`,
        };
      } else if (!before && !filled(now.model)) {
        result = { state: "unknown", missing: [] }; // nothing to compare with, and not worth keeping as the first good copy
      } else {
        if (!good || !data.equals(readFileSync(good.path))) keep(dir, data);
        result = { state: "ok", missing: [], lastGood: copies(dir)[0]?.at };
      }
    }
    if (st) seen = { path, mtime: st.mtimeMs, size: st.size, result };
    return result;
  } catch {
    return { state: "unknown", missing: [] }; // mid-write or locked: the next poll looks again
  }
}

/** Put the last good copy back. The file it replaces is kept beside the copies. */
export function restoreConfig(): { ok: boolean; saved?: string; error?: string } {
  if (checkConfig().state !== "damaged") return { ok: false, error: "The settings file looks fine, so there's nothing to restore." };
  const good = copies(dirFor())[0];
  if (!good) return { ok: false, error: "There's no good copy to restore yet." };
  const path = livePath();
  let saved: string | undefined;
  if (existsSync(path)) {
    saved = join(dirFor(), `replaced.${Date.now()}.yaml`);
    copyFileSync(path, saved);
  }
  replaceFile(path, readFileSync(good.path));
  seen = null;
  return { ok: checkConfig().state === "ok", saved };
}

/** The sections were removed on purpose: treat the file as it is now as the good one. */
export function acceptConfig(): { ok: boolean; error?: string } {
  const data = existsSync(livePath()) ? readFileSync(livePath()) : null;
  if (!data || !parse(data.toString("utf8"))) return { ok: false, error: "The settings file can't be read, so it can't be kept. Restore the last good one." };
  keep(dirFor(), data);
  seen = null;
  return { ok: true };
}
