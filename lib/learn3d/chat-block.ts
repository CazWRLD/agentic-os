/**
 * The ```model3d block Celeste writes in chat to show a 3D model.
 *
 *   ```model3d
 *   {"open": "engine-4stroke"}            ← a built-in or saved model, by id
 *   ```
 *   ```model3d
 *   {"format": "darkhorse.model/1", "id": "jet-engine", "title": "…", "parts": [...], "steps": [...]}
 *   ```
 *
 * Shared by the reply card (markdown.tsx) and the chat page, which opens the last
 * finished block when a reply ends.
 */

import { modelId } from "./scene";

export const MODEL_EVENT = "aos:open-model";
export type OpenModelDetail = { id?: string; scene?: unknown };

/** What a block asks for, or null if it's not usable (yet: a streaming block is incomplete JSON). */
export function parseModelBlock(body: string): (OpenModelDetail & { title: string; parts: number; steps: number }) | null {
  let v: unknown;
  try { v = JSON.parse(body.trim()); } catch { return null; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Array.isArray(o.parts) && o.parts.length) {
    return { scene: o, title: typeof o.title === "string" ? o.title : "3D model", parts: o.parts.length, steps: Array.isArray(o.steps) ? o.steps.length : 0 };
  }
  const id = modelId(o.open ?? o.id ?? o.model);
  return id ? { id, title: typeof o.title === "string" ? o.title : id.replace(/-/g, " "), parts: 0, steps: 0 } : null;
}

/** The last complete model3d block in a reply. */
export function lastModelBlock(text: string): OpenModelDetail | null {
  const re = /```model3d[^\n]*\n([\s\S]*?)\n\s*```/g;
  let m: RegExpExecArray | null;
  let last: string | null = null;
  while ((m = re.exec(text))) last = m[1];
  if (last === null) return null;
  const p = parseModelBlock(last);
  return p ? (p.scene ? { scene: p.scene } : { id: p.id }) : null;
}
