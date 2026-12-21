/**
 * Keyframe evaluation. A keyframe's `interp` describes how the value leaves it; the next key's
 * ease-in/ease decides how the value arrives. `f` is a source-anchored frame (see model.ts), so
 * keyframes travel with the clip's content when it is moved or trimmed.
 */
import type { Keyframe, Param } from "./model";

const easesOut = (k: Keyframe) => k.interp === "ease-out" || k.interp === "ease" || k.interp === "bezier";
const easesIn = (k: Keyframe) => k.interp === "ease-in" || k.interp === "ease" || k.interp === "bezier";

export function evalParam(p: Param, f: number): number {
  const ks = p.keyframes;
  if (!ks || ks.length === 0) return p.value;
  if (f <= ks[0].f) return ks[0].v;
  const last = ks[ks.length - 1];
  if (f >= last.f) return last.v;
  let i = 0;
  while (i < ks.length - 1 && ks[i + 1].f <= f) i++;
  const a = ks[i], b = ks[i + 1];
  if (a.interp === "hold") return a.v;
  let t = (f - a.f) / (b.f - a.f);
  const o = easesOut(a), n = easesIn(b);
  if (o && n) t = t * t * (3 - 2 * t);
  else if (o) t = t * t;
  else if (n) t = 1 - (1 - t) * (1 - t);
  return a.v + (b.v - a.v) * t;
}

export const isAnimated = (p: Param) => !!p.keyframes && p.keyframes.length > 0;

/** Insert or replace the keyframe at `f` (immutable). */
export function upsertKeyframe(p: Param, f: number, v: number, interp: Keyframe["interp"] = "linear"): Param {
  const ks = (p.keyframes ?? []).filter((k) => k.f !== f);
  const prev = p.keyframes?.find((k) => k.f === f);
  ks.push({ f, v, interp: prev?.interp ?? interp });
  ks.sort((a, b) => a.f - b.f);
  return { ...p, keyframes: ks };
}

export function removeKeyframeAt(p: Param, f: number): Param {
  const ks = (p.keyframes ?? []).filter((k) => k.f !== f);
  return ks.length ? { ...p, keyframes: ks } : { value: p.keyframes?.find((k) => k.f === f)?.v ?? p.value };
}

/** Set a param value at frame `f`: adds/updates a keyframe if the param is animated, else sets the static value. */
export function setValueAt(p: Param, f: number, v: number): Param {
  return isAnimated(p) ? upsertKeyframe(p, f, v) : { value: v };
}

export const keyAt = (p: Param, f: number) => p.keyframes?.find((k) => k.f === f) ?? null;
export const prevKey = (p: Param, f: number) => [...(p.keyframes ?? [])].reverse().find((k) => k.f < f) ?? null;
export const nextKey = (p: Param, f: number) => (p.keyframes ?? []).find((k) => k.f > f) ?? null;
