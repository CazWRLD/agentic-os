/**
 * The Settings page's choices as saved on this PC: ~/.hermes/agentic-os/ui-settings.json.
 * The browser keeps its own copy for speed, but that copy is per browser and can be cleared.
 * The Save button writes this file, and every page load puts it back (components/settings/saved-settings.tsx).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BRAIN_THEMES, DEFAULT_BRAIN_PREFS, type BrainPrefs } from "./brain-prefs";
import { SEARCH_ENGINES } from "./search-engine";
import type { SavedSettings } from "./settings-sync";

const DIR = join(homedir(), ".hermes", "agentic-os");
const FILE = join(DIR, "ui-settings.json");

/** Keep only known fields with sane values; null when it isn't a settings object at all. */
export function cleanSettings(raw: unknown): SavedSettings | null {
  const r = raw as Partial<SavedSettings> | null;
  if (!r || typeof r !== "object" || !r.brain || !r.autocorrect) return null;
  const b = r.brain as Partial<BrainPrefs>;
  const d = DEFAULT_BRAIN_PREFS;
  const num = (v: unknown, lo: number, hi: number, or: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or;
  const bool = (v: unknown, or: boolean) => (typeof v === "boolean" ? v : or);
  const { mode, learned } = r.autocorrect;
  return {
    brain: {
      repel: num(b.repel, 10, 200, d.repel),
      linkLen: num(b.linkLen, 10, 150, d.linkLen),
      particles: bool(b.particles, d.particles),
      rotate: bool(b.rotate, d.rotate),
      stars: bool(b.stars, d.stars),
      theme: typeof b.theme === "number" && BRAIN_THEMES[b.theme] ? b.theme : "auto",
    },
    autocorrect: {
      mode: mode === "suggest" || mode === "off" ? mode : "fix",
      learned: Array.isArray(learned)
        ? [...new Set(learned.filter((w): w is string => typeof w === "string" && w.length > 0 && w.length <= 60))].sort().slice(0, 5000)
        : [],
    },
    search_engine: SEARCH_ENGINES.find((e) => e.id === r.search_engine)?.id ?? "bing",
  };
}

/** What was saved, or null when nothing has been saved yet. */
export function readSavedSettings(): SavedSettings | null {
  try {
    return cleanSettings(JSON.parse(readFileSync(FILE, "utf8")));
  } catch {
    return null;
  }
}

export function writeSavedSettings(s: SavedSettings): void {
  mkdirSync(DIR, { recursive: true });
  const tmp = join(DIR, `ui-settings.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(s, null, 1));
  renameSync(tmp, FILE);
}
