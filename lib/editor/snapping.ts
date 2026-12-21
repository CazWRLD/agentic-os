/** Snapping: candidates are clip edges, markers, the playhead and In/Out. Threshold is in pixels. */
import type { Sequence } from "./model";

export const SNAP_PX = 8;

export function snapPoints(seq: Sequence, exclude: Set<string> = new Set(), playhead = seq.playhead): number[] {
  const pts = new Set<number>([0, playhead]);
  for (const t of seq.tracks) for (const i of t.items) {
    if (exclude.has(i.id)) continue;
    pts.add(i.start); pts.add(i.end);
  }
  for (const m of seq.markers) pts.add(m.f);
  if (seq.inPoint !== undefined) pts.add(seq.inPoint);
  if (seq.outPoint !== undefined) pts.add(seq.outPoint + 1);
  return [...pts].sort((a, b) => a - b);
}

/** Nearest candidate within `thresholdFrames` (binary search). */
export function snap(f: number, points: number[], thresholdFrames: number): { f: number; snapped: boolean } {
  if (!points.length) return { f, snapped: false };
  let lo = 0, hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid] < f) lo = mid + 1; else hi = mid;
  }
  let best = points[lo];
  if (lo > 0 && Math.abs(points[lo - 1] - f) <= Math.abs(best - f)) best = points[lo - 1];
  return Math.abs(best - f) <= thresholdFrames ? { f: best, snapped: true } : { f, snapped: false };
}

/** Snap a dragged range [start, end): whichever edge lands closer to a candidate wins. Returns the delta to apply. */
export function snapRange(start: number, end: number, points: number[], thresholdFrames: number): { delta: number; at: number | null } {
  const a = snap(start, points, thresholdFrames);
  const b = snap(end, points, thresholdFrames);
  const da = a.snapped ? a.f - start : Infinity;
  const db = b.snapped ? b.f - end : Infinity;
  if (!a.snapped && !b.snapped) return { delta: 0, at: null };
  return Math.abs(da) <= Math.abs(db) ? { delta: da, at: a.f } : { delta: db, at: b.f };
}
