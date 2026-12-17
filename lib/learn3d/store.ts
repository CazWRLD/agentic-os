/**
 * Where Learning Station 3D models live on disk:
 *   ~/.hermes/agentic-os/models/<id>.json       scene documents (Celeste writes these too)
 *   ~/.hermes/agentic-os/models/files/<name>.glb imported GLB files
 * Override the folder with AGENTIC_OS_MODELS_DIR (tests use a temp folder).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { builtin, builtinIds, builtinList } from "./examples";
import { FORMAT, modelId, parseScene, type Scene } from "./scene";

export const MAX_GLB = 64 * 1024 * 1024;

export function modelsDir(): string {
  return process.env.AGENTIC_OS_MODELS_DIR ?? join(homedir(), ".hermes", "agentic-os", "models");
}
const filesDir = () => join(modelsDir(), "files");

/** A safe GLB file name, or null. */
export function glbName(raw: string): string | null {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const stem = base.replace(/\.(glb|gltf)$/i, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60);
  return stem.length >= 1 ? `${stem}.glb` : null;
}

export type SavedInfo = { id: string; title: string; summary?: string; parts: number; steps: number; updated: number; parentModel?: string };

export function listModels(): { builtin: ReturnType<typeof builtinList>; saved: SavedInfo[]; files: string[] } {
  const dir = modelsDir();
  const saved: SavedInfo[] = [];
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const p = join(dir, f);
        const { scene } = parseScene(readFileSync(p, "utf8"));
        if (!scene) continue;
        saved.push({ id: f.slice(0, -5), title: scene.title, summary: scene.summary, parts: scene.parts.length, steps: scene.steps.length, updated: statSync(p).mtimeMs, parentModel: scene.parentModel });
      } catch { /* skip unreadable */ }
    }
  }
  saved.sort((a, b) => b.updated - a.updated);
  const files = existsSync(filesDir()) ? readdirSync(filesDir()).filter((f) => /\.glb$/i.test(f)) : [];
  return { builtin: builtinList(), saved, files };
}

/** A model by id: one you saved wins over a built-in of the same name. */
export function getModel(raw: string): { scene: Scene; warnings: string[]; builtin: boolean } | null {
  const id = modelId(raw);
  if (!id) return null;
  const p = join(modelsDir(), `${id}.json`);
  if (existsSync(p)) {
    const r = parseScene(readFileSync(p, "utf8"));
    if (r.scene) return { scene: { ...r.scene, id }, warnings: r.warnings, builtin: false };
  }
  const b = builtin(id);
  return b ? { scene: b, warnings: [], builtin: true } : null;
}

/** Save a scene. A built-in's id gets a suffix so the example stays intact. */
export function saveModel(input: unknown): { id: string; warnings: string[] } | { error: string } {
  const r = parseScene(input);
  if (!r.scene) return { error: r.error ?? "Not a model." };
  let id = r.scene.id;
  if (builtinIds().includes(id)) id = `${id}-custom`;
  const dir = modelsDir();
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `${id}.json`);
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...r.scene, id, format: FORMAT }, null, 1));
  renameSync(tmp, p);
  return { id, warnings: r.warnings };
}

export function deleteModel(raw: string): boolean {
  const id = modelId(raw);
  if (!id) return false;
  const p = join(modelsDir(), `${id}.json`);
  if (!existsSync(p)) return false;
  unlinkSync(p);
  return true;
}

/** Store an uploaded GLB and make a scene around it whose named nodes become parts. */
export function importGlb(rawName: string, bytes: Uint8Array, title?: string): { id: string; file: string } | { error: string } {
  const name = glbName(rawName);
  if (!name) return { error: "Give the file a name." };
  if (bytes.byteLength > MAX_GLB) return { error: "That file is over 64 MB." };
  if (bytes.byteLength < 20 || String.fromCharCode(...bytes.slice(0, 4)) !== "glTF") return { error: "That isn't a binary glTF (.glb) file." };
  mkdirSync(filesDir(), { recursive: true });
  writeFileSync(join(filesDir(), name), bytes);
  const stem = name.replace(/\.glb$/, "");
  const label = (title?.trim() || stem.replace(/[-_.]+/g, " ")).slice(0, 80);
  const saved = saveModel({
    id: `glb-${stem}`, title: label, summary: `Imported from ${name}. Each named piece of the file is a part you can click, hide or explode.`,
    parts: [{ id: "model", name: label, kind: "system", geometry: { type: "glb", src: name }, expand: true, function: "Imported model. Ask Celeste to annotate its parts." }],
    steps: [{ title: "Overview", say: `This is ${label}, imported from a GLB file. Click any part to inspect it, or ask me to annotate it.`, focus: ["model"] }],
  });
  if ("error" in saved) return saved;
  return { id: saved.id, file: name };
}

export function glbPath(raw: string): string | null {
  const name = glbName(raw);
  if (!name) return null;
  const p = join(filesDir(), name);
  return existsSync(p) ? p : null;
}
