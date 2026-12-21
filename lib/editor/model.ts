/**
 * Dark Horse Editor: project data model (our own plain JSON, saved as *.dhproj.json).
 *
 * Time is always an integer count of frames at the sequence rate. Source positions
 * (`srcIn`, keyframe `f`) are also counted in sequence-rate frames from the start of the
 * media, so a 25 fps clip in a 30 fps sequence is addressed by time, not by its own frames.
 * Convert to seconds only at the media boundary (`framesToSeconds`).
 */

export type Rate = { num: number; den: number };
export type Frames = number;

export type MarkerColor = "green" | "amber" | "red" | "cyan" | "white";
export interface Marker { id: string; f: Frames; dur?: Frames; name: string; comment?: string; color: MarkerColor }

export type Interp = "linear" | "hold" | "ease-in" | "ease-out" | "ease" | "bezier";
export interface Keyframe { f: Frames; v: number; interp: Interp }
export interface Param { value: number; keyframes?: Keyframe[] }

export type BlendMode = "normal" | "multiply" | "screen" | "overlay" | "add" | "soft-light";
export const BLEND_MODES: BlendMode[] = ["normal", "multiply", "screen", "overlay", "add", "soft-light"];

export type EffectType = "lumetri-lite" | "gaussian-blur" | "bw" | "flip" | "crop";
export interface EffectInstance { id: string; type: EffectType; enabled: boolean; params: Record<string, Param> }

export type TransitionType = "cross-dissolve" | "dip-black" | "audio-constant-power";
export interface Transition { type: TransitionType; duration: Frames; align: "center" | "start" | "end" }

export interface Motion { x: Param; y: Param; scale: Param; rotation: Param; anchorX: Param; anchorY: Param }

export interface TrackItem {
  id: string;
  kind: "clip" | "adjustment";
  source?: { type: "media"; mediaId: string; stream: "video" | "audio" };
  start: Frames; // timeline range [start, end)
  end: Frames;
  srcIn: Frames; // source position (sequence-rate frames) shown at `start`
  speed: 1;
  reverse: false;
  linkGroup?: string;
  enabled: boolean;
  name: string;
  effects: EffectInstance[];
  motion: Motion;
  opacity: { value: Param; blend: BlendMode };
  audio?: { gainDb: number; volumeDb: Param; pan: Param };
  transitionIn?: Transition;
  transitionOut?: Transition;
  markers: Marker[];
}

export interface Track {
  id: string;
  kind: "video" | "audio";
  name: string;
  index: number; // V1 = 0 counting up; A1 = 0 counting down
  locked: boolean;
  syncLock: boolean;
  targeted: boolean;
  enabled: boolean; // eye (video) / output (audio)
  muted?: boolean;
  solo?: boolean;
  volumeDb?: number;
  pan?: number;
  height?: number;
  items: TrackItem[];
}

export interface Sequence {
  id: string;
  name: string;
  rate: Rate;
  width: number;
  height: number;
  sampleRate: 48000;
  tracks: Track[];
  inPoint?: Frames; // inclusive
  outPoint?: Frames; // inclusive
  playhead: Frames;
  markers: Marker[];
  settings: { snapping: boolean; linkedSelection: boolean; rippleMarkers: boolean };
}

export interface MediaRef {
  id: string;
  name: string;
  path: string;
  proxy?: string;
  proxyStatus?: "pending" | "running" | "ready" | "error";
  rate: Rate;
  durationFrames: Frames; // at the media's own rate
  durationSec: number;
  width: number;
  height: number;
  hasVideo: boolean;
  hasAudio: boolean;
  srcIn?: Frames; // source monitor marks, sequence-rate frames, inclusive
  srcOut?: Frames;
  markers: Marker[];
  /** frames in the thumbnail sprite strip, once built */
  thumbs?: number;
  /** waveform peak pairs per second, once built */
  peaks?: number;
}

export interface Project {
  version: 1;
  id: string;
  name: string;
  media: MediaRef[];
  sequences: Sequence[];
  activeSequenceId: string;
  created: number;
  modified: number;
}

// ---------- ids ----------
let idCounter = 0;
export function newId(prefix = "x"): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ---------- time ----------
export const fpsOf = (r: Rate) => r.num / r.den;
export const framesToSeconds = (f: Frames, r: Rate) => (f * r.den) / r.num;
export const secondsToFrames = (s: number, r: Rate) => Math.round((s * r.num) / r.den);

export const RATE_PRESETS: Record<string, Rate> = {
  "23.976": { num: 24000, den: 1001 },
  "24": { num: 24, den: 1 },
  "25": { num: 25, den: 1 },
  "29.97": { num: 30000, den: 1001 },
  "30": { num: 30, den: 1 },
  "50": { num: 50, den: 1 },
  "59.94": { num: 60000, den: 1001 },
  "60": { num: 60, den: 1 },
};

/** Snap an arbitrary float rate (from ffprobe) to the nearest standard rational rate. */
export function rateFromFloat(fps: number): Rate {
  let best: Rate = { num: Math.round(fps) || 30, den: 1 };
  let err = Infinity;
  for (const r of Object.values(RATE_PRESETS)) {
    const e = Math.abs(fpsOf(r) - fps);
    if (e < err) { err = e; best = r; }
  }
  return err < 0.05 ? { ...best } : { num: Math.round(fps * 1000), den: 1000 };
}

/** Media length expressed in sequence-rate frames. */
export function mediaLengthIn(seq: Sequence, m: MediaRef): Frames {
  return Math.max(1, Math.floor(m.durationSec * fpsOf(seq.rate) + 1e-6));
}

// ---------- factories ----------
export const param = (value: number): Param => ({ value });

export function defaultMotion(w: number, h: number): Motion {
  return { x: param(w / 2), y: param(h / 2), scale: param(100), rotation: param(0), anchorX: param(w / 2), anchorY: param(h / 2) };
}

export function makeTrack(kind: "video" | "audio", index: number): Track {
  const name = `${kind === "video" ? "V" : "A"}${index + 1}`;
  return {
    id: newId(kind === "video" ? "v" : "a"), kind, name, index,
    locked: false, syncLock: true, targeted: index === 0, enabled: true,
    ...(kind === "audio" ? { muted: false, solo: false, volumeDb: 0, pan: 0 } : {}),
    items: [],
  };
}

export function createSequence(opts: Partial<Pick<Sequence, "name" | "rate" | "width" | "height">> = {}): Sequence {
  return {
    id: newId("s"),
    name: opts.name ?? "Sequence 01",
    rate: opts.rate ?? { num: 30, den: 1 },
    width: opts.width ?? 1920,
    height: opts.height ?? 1080,
    sampleRate: 48000,
    tracks: [makeTrack("video", 0), makeTrack("video", 1), makeTrack("video", 2), makeTrack("audio", 0), makeTrack("audio", 1), makeTrack("audio", 2)],
    playhead: 0,
    markers: [],
    settings: { snapping: true, linkedSelection: true, rippleMarkers: true },
  };
}

export function createProject(name = "untitled"): Project {
  const seq = createSequence();
  const now = Date.now();
  return { version: 1, id: newId("p"), name, media: [], sequences: [seq], activeSequenceId: seq.id, created: now, modified: now };
}

export function makeItem(seq: Sequence, o: {
  kind?: "clip" | "adjustment"; media?: MediaRef; stream?: "video" | "audio";
  start: Frames; end: Frames; srcIn?: Frames; linkGroup?: string; name?: string;
}): TrackItem {
  const isAudio = o.stream === "audio";
  return {
    id: newId("i"),
    kind: o.kind ?? "clip",
    ...(o.media ? { source: { type: "media" as const, mediaId: o.media.id, stream: o.stream ?? "video" } } : {}),
    start: o.start, end: o.end, srcIn: o.srcIn ?? 0, speed: 1, reverse: false,
    ...(o.linkGroup ? { linkGroup: o.linkGroup } : {}),
    enabled: true,
    name: o.name ?? o.media?.name ?? (o.kind === "adjustment" ? "Adjustment layer" : "clip"),
    effects: [],
    motion: defaultMotion(seq.width, seq.height),
    opacity: { value: param(100), blend: "normal" },
    ...(isAudio ? { audio: { gainDb: 0, volumeDb: param(0), pan: param(0) } } : {}),
    markers: [],
  };
}

// ---------- lookups ----------
export const activeSequence = (p: Project): Sequence => p.sequences.find((s) => s.id === p.activeSequenceId) ?? p.sequences[0];
export const videoTracks = (s: Sequence) => s.tracks.filter((t) => t.kind === "video").sort((a, b) => a.index - b.index);
export const audioTracks = (s: Sequence) => s.tracks.filter((t) => t.kind === "audio").sort((a, b) => a.index - b.index);
export const trackById = (s: Sequence, id: string) => s.tracks.find((t) => t.id === id);

export function findItem(s: Sequence, id: string): { track: Track; item: TrackItem } | null {
  for (const track of s.tracks) {
    const item = track.items.find((i) => i.id === id);
    if (item) return { track, item };
  }
  return null;
}

export const itemAt = (t: Track, f: Frames) => t.items.find((i) => i.start <= f && f < i.end) ?? null;

export function sequenceEnd(s: Sequence): Frames {
  let e = 0;
  for (const t of s.tracks) for (const i of t.items) e = Math.max(e, i.end);
  return e;
}

export const sortItems = (t: Track) => { t.items.sort((a, b) => a.start - b.start); };

/** Throws if any track has overlapping or empty items. Used by tests and as a guard after edits. */
export function assertValid(s: Sequence) {
  for (const t of s.tracks) {
    const items = [...t.items].sort((a, b) => a.start - b.start);
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      if (!(it.end > it.start)) throw new Error(`${t.name}: empty item ${it.id}`);
      if (it.start < 0) throw new Error(`${t.name}: negative start ${it.id}`);
      if (it.srcIn < 0) throw new Error(`${t.name}: negative srcIn ${it.id}`);
      if (k && items[k - 1].end > it.start) throw new Error(`${t.name}: overlap ${items[k - 1].id} / ${it.id}`);
    }
  }
}
