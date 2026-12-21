/**
 * Where the maps live on disk: ~/.hermes/agentic-os/maps/<kind>.json, with the last 40
 * versions in <kind>.history.json so any edit (yours or the assistant's) can be undone.
 * Override the folder with AGENTIC_OS_MAPS_DIR (previews and tests use their own).
 *
 * The Console is the only writer: the page and scripts/maps.mjs both send edits to /api/maps,
 * so edits made at the same time land one after the other instead of overwriting each other.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { applyBusiness, outline, readBusiness, starterBusiness, type BusinessMap, type BusinessOp } from "./business";
import { applyIdeas, ideasOutline, readIdeas, starterIdeas, type IdeaMap, type IdeaOp } from "./ideas";

export type MapDoc = { rev: number; updated: number };
type Kind<D extends MapDoc, O> = { read: (raw: unknown) => D | null; starter: () => D; apply: (doc: D, ops: O[]) => D; outline: (doc: D) => string };

const KINDS = {
  business: { read: readBusiness, starter: starterBusiness, apply: applyBusiness, outline } satisfies Kind<BusinessMap, BusinessOp>,
  ideas: { read: readIdeas, starter: starterIdeas, apply: applyIdeas, outline: (m: IdeaMap) => ideasOutline(m, imagesDir().replace(/\\/g, "/")) } satisfies Kind<IdeaMap, IdeaOp>,
};
export type MapKind = keyof typeof KINDS;
export const isMapKind = (k: string): k is MapKind => Object.hasOwn(KINDS, k);

const KEEP = 40;
const kindOf = (k: MapKind) => KINDS[k] as unknown as Kind<MapDoc, unknown>;

export function mapsDir(): string {
  return process.env.AGENTIC_OS_MAPS_DIR ?? join(homedir(), ".hermes", "agentic-os", "maps");
}
export const imagesDir = () => join(mapsDir(), "images");
const file = (k: MapKind) => join(mapsDir(), `${k}.json`);
const historyFile = (k: MapKind) => join(mapsDir(), `${k}.history.json`);

function write(path: string, data: unknown) {
  mkdirSync(mapsDir(), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  renameSync(tmp, path);
}

function history(k: MapKind): MapDoc[] {
  try { const h = JSON.parse(readFileSync(historyFile(k), "utf8")); return Array.isArray(h) ? h : []; } catch { return []; }
}

export function readMap(k: MapKind): MapDoc {
  const p = file(k);
  if (!existsSync(p)) {
    const doc = kindOf(k).starter();
    doc.rev = 1;
    doc.updated = Date.now();
    write(p, doc);
    return doc;
  }
  let doc: MapDoc | null = null;
  try { doc = kindOf(k).read(JSON.parse(readFileSync(p, "utf8"))); } catch { /* handled below */ }
  // Never start over on top of a file we couldn't read: that would lose the map.
  if (!doc) throw new Error(`The saved map couldn't be read. It is still at ${p}.`);
  return doc;
}

export const canUndo = (k: MapKind) => history(k).length > 0;

/** Apply edits and save. Throws with a plain reason when an edit doesn't fit; nothing is saved then. */
export function editMap(k: MapKind, ops: unknown[]): MapDoc {
  const before = readMap(k);
  const next = kindOf(k).apply(before, ops);
  next.rev = before.rev + 1;
  next.updated = Date.now();
  write(historyFile(k), [...history(k), before].slice(-KEEP));
  write(file(k), next);
  return next;
}

/** Back to the version before the last edit. */
export function undoMap(k: MapKind): MapDoc {
  const h = history(k);
  const raw = h.pop();
  const prev = raw && kindOf(k).read(raw);
  if (!prev) throw new Error("There's nothing to undo.");
  prev.rev = readMap(k).rev + 1;
  prev.updated = Date.now();
  write(file(k), prev);
  write(historyFile(k), h);
  return prev;
}

export const mapOutline = (k: MapKind) => kindOf(k).outline(readMap(k));
