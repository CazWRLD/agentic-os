/** Effect catalogue: our own small, curated list. Each has a preview (compositor) and an export (ffmpeg) mapping. */
import type { EffectInstance, EffectType, Param } from "./model";
import { newId } from "./model";

export type ParamDef = { key: string; label: string; min: number; max: number; step: number; def: number; unit?: string };
export type EffectDef = { type: EffectType; label: string; params: ParamDef[]; section?: string };

export const LUMETRI_BASIC: ParamDef[] = [
  { key: "temperature", label: "Temperature", min: -100, max: 100, step: 1, def: 0 },
  { key: "tint", label: "Tint", min: -100, max: 100, step: 1, def: 0 },
  { key: "saturation", label: "Saturation", min: 0, max: 200, step: 1, def: 100 },
  { key: "exposure", label: "Exposure", min: -4, max: 4, step: 0.05, def: 0 },
  { key: "contrast", label: "Contrast", min: -100, max: 100, step: 1, def: 0 },
  { key: "highlights", label: "Highlights", min: -100, max: 100, step: 1, def: 0 },
  { key: "shadows", label: "Shadows", min: -100, max: 100, step: 1, def: 0 },
  { key: "whites", label: "Whites", min: -100, max: 100, step: 1, def: 0 },
  { key: "blacks", label: "Blacks", min: -100, max: 100, step: 1, def: 0 },
];
export const LUMETRI_VIGNETTE: ParamDef[] = [
  { key: "vigAmount", label: "Amount", min: -5, max: 5, step: 0.1, def: 0 },
  { key: "vigMidpoint", label: "Midpoint", min: 0, max: 100, step: 1, def: 50 },
  { key: "vigRoundness", label: "Roundness", min: -100, max: 100, step: 1, def: 0 },
  { key: "vigFeather", label: "Feather", min: 0, max: 100, step: 1, def: 50 },
];

export const EFFECTS: EffectDef[] = [
  { type: "lumetri-lite", label: "Color (Basic + Vignette)", params: [...LUMETRI_BASIC, ...LUMETRI_VIGNETTE] },
  { type: "gaussian-blur", label: "Gaussian Blur", params: [{ key: "blurriness", label: "Blurriness", min: 0, max: 100, step: 0.5, def: 10 }] },
  { type: "bw", label: "Black & White", params: [] },
  { type: "flip", label: "Flip", params: [
    { key: "horizontal", label: "Horizontal", min: 0, max: 1, step: 1, def: 1 },
    { key: "vertical", label: "Vertical", min: 0, max: 1, step: 1, def: 0 },
  ] },
  { type: "crop", label: "Crop", params: [
    { key: "left", label: "Left %", min: 0, max: 100, step: 0.5, def: 0 },
    { key: "top", label: "Top %", min: 0, max: 100, step: 0.5, def: 0 },
    { key: "right", label: "Right %", min: 0, max: 100, step: 0.5, def: 0 },
    { key: "bottom", label: "Bottom %", min: 0, max: 100, step: 0.5, def: 0 },
  ] },
];

export const effectDef = (t: EffectType) => EFFECTS.find((e) => e.type === t)!;

export function makeEffect(type: EffectType): EffectInstance {
  const params: Record<string, Param> = {};
  for (const p of effectDef(type).params) params[p.key] = { value: p.def };
  return { id: newId("fx"), type, enabled: true, params };
}
