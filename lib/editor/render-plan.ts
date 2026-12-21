/**
 * The render plan: which layers are visible, from which source time, with what alpha envelope.
 * Shared by the Program monitor (canvas compositor) and the export graph (ffmpeg), so the two
 * agree on timing, transitions, track order, mute/solo and disabled clips.
 *
 * Transitions live on the incoming clip (`transitionIn`). A centred cross-dissolve of length d
 * starts d/2 before the cut: the incoming clip is drawn early (using its handle) and fades in on
 * top of the outgoing clip, which is held d/2 past the cut. Dip to black fades the outgoing clip
 * out over the first half and the incoming clip in over the second half.
 */
import {
  type Frames, type MediaRef, type Project, type Sequence, type Track, type TrackItem,
  audioTracks, fpsOf, mediaLengthIn, videoTracks,
} from "./model";
import { evalParam } from "./keyframes";

export type Layer = {
  item: TrackItem;
  track: Track;
  media?: MediaRef;
  /** Timeline range this layer draws in, after transition handles: [from, to). */
  from: Frames;
  to: Frames;
  /** Source frame (sequence-rate) at timeline frame `from`. */
  srcAt: Frames;
  /** Fades as [startFrame, endFrame, fromAlpha, toAlpha] in timeline frames. */
  fades: [Frames, Frames, number, number][];
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function handleRoom(seq: Sequence, media: MediaRef | undefined, it: TrackItem) {
  const lim = media ? mediaLengthIn(seq, media) : Number.POSITIVE_INFINITY;
  return { head: it.srcIn, tail: lim - (it.srcIn + (it.end - it.start)) };
}

function trackLayers(p: Project, seq: Sequence, t: Track): Layer[] {
  const items = [...t.items].sort((a, b) => a.start - b.start);
  const out: Layer[] = [];
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (!it.enabled) continue;
    const media = it.source?.type === "media" ? p.media.find((m) => m.id === it.source!.mediaId) : undefined;
    if (it.kind === "clip" && !media) continue;
    out.push({ item: it, track: t, media, from: it.start, to: it.end, srcAt: it.srcIn, fades: [] });
  }
  // transitions between abutting clips on this track
  for (let k = 0; k < out.length; k++) {
    const L = out[k];
    const tr = L.item.transitionIn;
    if (!tr) continue;
    const prev = out[k - 1] && out[k - 1].item.end === L.item.start ? out[k - 1] : null;
    const cut = L.item.start;
    if (tr.type === "dip-black" || !prev) {
      // dip (or a fade from nothing when there's no outgoing clip)
      const half = prev ? Math.floor(tr.duration / 2) : tr.duration;
      if (prev) prev.fades.push([cut - half, cut, 1, 0]);
      L.fades.push([cut, cut + (tr.duration - (prev ? half : 0)), 0, 1]);
      continue;
    }
    // cross-dissolve: overlap using handles
    let pre = tr.align === "start" ? 0 : tr.align === "end" ? tr.duration : Math.floor(tr.duration / 2);
    let post = tr.duration - pre;
    pre = Math.min(pre, handleRoom(seq, L.media, L.item).head, L.item.end - L.item.start);
    post = Math.min(post, handleRoom(seq, prev.media, prev.item).tail, prev.item.end - prev.item.start);
    L.from = cut - pre;
    L.srcAt = L.item.srcIn - pre;
    prev.to = cut + post;
    if (pre + post > 0) {
      L.fades.push([cut - pre, cut + post, 0, 1]);
      // audio needs the outgoing side to fade too (constant-power style crossfade)
      if (t.kind === "audio") prev.fades.push([cut - pre, cut + post, 1, 0]);
    }
  }
  for (let k = 0; k < out.length; k++) {
    const L = out[k];
    if (L.item.transitionOut) {
      const d = Math.min(L.item.transitionOut.duration, L.item.end - L.item.start);
      L.fades.push([L.item.end - d, L.item.end, 1, 0]);
    }
  }
  return out;
}

/** Video layers bottom (V1) to top, in draw order. Hidden tracks are dropped. */
export function videoLayers(p: Project, seq: Sequence): Layer[] {
  return videoTracks(seq).filter((t) => t.enabled).flatMap((t) => trackLayers(p, seq, t));
}

/** Audio layers that should be heard (mute and solo applied). */
export function audioLayers(p: Project, seq: Sequence): Layer[] {
  const ts = audioTracks(seq);
  const solo = ts.some((t) => t.solo);
  return ts.filter((t) => t.enabled && !t.muted && (!solo || t.solo)).flatMap((t) => trackLayers(p, seq, t));
}

export const activeAt = (layers: Layer[], f: Frames) => layers.filter((l) => l.from <= f && f < l.to);

/** Source frame shown by a layer at timeline frame f. */
export const layerSrcFrame = (l: Layer, f: Frames) => l.srcAt + (f - l.from);

/** Transition envelope at f (1 = fully visible). */
export function fadeAt(l: Layer, f: Frames): number {
  let a = 1;
  for (const [s, e, x, y] of l.fades) {
    if (f < s) a *= x;
    else if (f >= e) a *= y;
    else a *= x + (y - x) * clamp01((f - s) / Math.max(1, e - s));
  }
  return a;
}

/** Param value for an item at timeline frame f (keyframes are source-anchored). */
export const paramAt = (it: TrackItem, param: { value: number; keyframes?: { f: number; v: number; interp: string }[] } | undefined, f: Frames) =>
  param ? evalParam(param as Parameters<typeof evalParam>[0], it.srcIn + (f - it.start)) : 0;

/** Range to render: In..Out (inclusive) or the whole sequence. */
export function renderRange(seq: Sequence, useInOut: boolean, end: Frames): { a: Frames; b: Frames } {
  if (useInOut && seq.inPoint !== undefined && seq.outPoint !== undefined && seq.outPoint >= seq.inPoint) return { a: seq.inPoint, b: seq.outPoint + 1 };
  return { a: 0, b: Math.max(1, end) };
}

export const secondsOf = (seq: Sequence, f: Frames) => f / fpsOf(seq.rate);
