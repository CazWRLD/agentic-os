/**
 * Three-point edit resolution. Out points are inclusive (the marked frame is part of the edit).
 * Given any three of source In/Out and sequence In/Out the fourth is inferred; missing source
 * marks default to the clip's ends and a missing sequence In defaults to the playhead.
 */
export type ThreePointInput = {
  srcIn?: number; srcOut?: number; seqIn?: number; seqOut?: number; playhead: number; clipLen: number;
};
export type ThreePointResult =
  | { ok: true; srcIn: number; srcEnd: number; seqIn: number; length: number }
  | { ok: false; error: string };

const has = (v: number | undefined): v is number => typeof v === "number";

export function resolveThreePoint(p: ThreePointInput): ThreePointResult {
  let srcIn: number, srcOut: number, seqIn: number;
  if (has(p.seqIn) && has(p.seqOut)) {
    const span = p.seqOut - p.seqIn;
    seqIn = p.seqIn;
    if (has(p.srcIn) && has(p.srcOut)) {
      if (p.srcOut - p.srcIn !== span) {
        return { ok: false, error: "Four marks with different durations. Clear one In or Out and try again." };
      }
      srcIn = p.srcIn; srcOut = p.srcOut;
    } else if (has(p.srcOut)) {
      srcOut = p.srcOut; srcIn = srcOut - span;
    } else {
      srcIn = p.srcIn ?? 0; srcOut = srcIn + span;
    }
  } else if (has(p.seqOut)) {
    // backtimed: the edit ends on the sequence Out
    srcIn = p.srcIn ?? 0; srcOut = p.srcOut ?? p.clipLen - 1;
    seqIn = p.seqOut - (srcOut - srcIn);
  } else {
    srcIn = p.srcIn ?? 0; srcOut = p.srcOut ?? p.clipLen - 1;
    seqIn = p.seqIn ?? p.playhead;
  }
  if (srcOut < srcIn) return { ok: false, error: "Source Out is before source In." };
  if (srcIn < 0 || srcOut > p.clipLen - 1) return { ok: false, error: "The marked range runs past the clip's media." };
  if (seqIn < 0) return { ok: false, error: "The edit would start before the sequence start." };
  const length = srcOut - srcIn + 1;
  return { ok: true, srcIn, srcEnd: srcIn + length, seqIn, length };
}
