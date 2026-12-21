/**
 * Every edit is a Command. `apply(project, cmd)` runs it on a deep copy and returns the new
 * project plus an inverse command, so the caller's state is never mutated and undo is exact.
 * Edits that can't be done cleanly throw EditError and leave the project untouched.
 *
 * Ripple rules (Premiere's model): tracks involved in an edit always shift; other unlocked,
 * sync-locked tracks shift too (an insert splits their clips and opens space). A ripple that
 * closes time on a sync-locked track that has media in the closed range is blocked instead of
 * silently cutting that media. Locked tracks are never touched.
 */
import {
  type EffectType, type Frames, type MarkerColor, type MediaRef, type Param, type Project, type Sequence,
  type Track, type TrackItem, type Transition, type TransitionType, type BlendMode, type Keyframe,
  activeSequence, assertValid, findItem, itemAt, makeItem, makeTrack, mediaLengthIn, newId, sortItems, videoTracks,
} from "./model";
import { evalParam, isAnimated, removeKeyframeAt, setValueAt, upsertKeyframe } from "./keyframes";
import { makeEffect } from "./effects";

export class EditError extends Error {}

export type Command<R = unknown> = { label: string; run: (p: Project) => R };

export function apply<R>(project: Project, cmd: Command<R>): { project: Project; inverse: Command<void>; result: R } {
  const before = structuredClone(project);
  const next = structuredClone(project);
  const result = cmd.run(next);
  for (const s of next.sequences) { for (const t of s.tracks) sortItems(t); assertValid(s); }
  return { project: next, inverse: restore(`undo ${cmd.label}`, before), result };
}

function restore(label: string, snapshot: Project): Command<void> {
  return {
    label,
    run: (p) => {
      const copy = structuredClone(snapshot) as unknown as Record<string, unknown>;
      const target = p as unknown as Record<string, unknown>;
      for (const k of Object.keys(target)) delete target[k];
      Object.assign(target, copy);
    },
  };
}

// ---------- history ----------
export const HISTORY_CAP = 500;
export type HistoryEntry = { label: string; before: Project; after: Project };
export type History = { past: HistoryEntry[]; future: HistoryEntry[] };
export const emptyHistory = (): History => ({ past: [], future: [] });

export function exec<R>(state: { project: Project; history: History }, cmd: Command<R>) {
  const { project, result } = apply(state.project, cmd);
  const past = [...state.history.past, { label: cmd.label, before: state.project, after: project }];
  if (past.length > HISTORY_CAP) past.splice(0, past.length - HISTORY_CAP);
  return { project, history: { past, future: [] }, result };
}

export function undo(state: { project: Project; history: History }) {
  const e = state.history.past[state.history.past.length - 1];
  if (!e) return null;
  return { project: e.before, history: { past: state.history.past.slice(0, -1), future: [e, ...state.history.future] }, label: e.label };
}

export function redo(state: { project: Project; history: History }) {
  const e = state.history.future[0];
  if (!e) return null;
  return { project: e.after, history: { past: [...state.history.past, e], future: state.history.future.slice(1) }, label: e.label };
}

// ---------- primitives (mutate a draft sequence) ----------
const lenOf = (i: TrackItem) => i.end - i.start;

function mediaFor(p: Project, i: TrackItem): MediaRef | undefined {
  return i.source?.type === "media" ? p.media.find((m) => m.id === i.source!.mediaId) : undefined;
}
/** Usable source length in sequence frames (adjustment layers are unbounded). */
function srcLimit(p: Project, seq: Sequence, i: TrackItem): number {
  const m = mediaFor(p, i);
  return m ? mediaLengthIn(seq, m) : Number.POSITIVE_INFINITY;
}

/** Split the item that spans frame f on this track. Returns the new right-hand item. */
export function splitAt(track: Track, f: Frames): TrackItem | null {
  const it = track.items.find((i) => i.start < f && f < i.end);
  if (!it) return null;
  const right: TrackItem = structuredClone(it);
  right.id = newId("i");
  right.start = f;
  right.srcIn = it.srcIn + (f - it.start);
  if (it.linkGroup) right.linkGroup = `${it.linkGroup}~${f}`;
  delete right.transitionIn;
  it.end = f;
  delete it.transitionOut;
  track.items.push(right);
  sortItems(track);
  return right;
}

export function clearRange(track: Track, a: Frames, b: Frames) {
  if (b <= a) return;
  splitAt(track, a);
  splitAt(track, b);
  track.items = track.items.filter((i) => !(i.start >= a && i.end <= b));
}

const shiftFrom = (track: Track, at: Frames, d: Frames, skip?: Set<string>) => {
  for (const i of track.items) if (i.start >= at && !skip?.has(i.id)) { i.start += d; i.end += d; }
};

function insertGap(track: Track, at: Frames, len: Frames) {
  splitAt(track, at);
  shiftFrom(track, at, len);
}

/** Shift the unlocked sync-locked tracks that aren't part of the edit. delta<0 closes [at, at-delta). */
function rippleOthers(seq: Sequence, involved: Set<string>, at: Frames, delta: Frames) {
  if (!delta) return;
  const others = seq.tracks.filter((t) => !involved.has(t.id) && !t.locked && t.syncLock);
  if (delta > 0) { for (const t of others) insertGap(t, at, delta); return; }
  const end = at - delta;
  for (const t of others) {
    const hit = t.items.find((i) => i.start < end && i.end > at);
    if (hit) throw new EditError(`${t.name} is sync-locked and has media in the way. Turn off its sync lock or cut it first.`);
  }
  for (const t of others) shiftFrom(t, end, delta);
}

function rippleMarkers(seq: Sequence, at: Frames, delta: Frames, deleteInside = false) {
  if (!delta) return;
  if (delta < 0 && deleteInside) seq.markers = seq.markers.filter((m) => !(m.f >= at && m.f < at - delta));
  if (!seq.settings.rippleMarkers) return;
  const pivot = delta < 0 ? at - delta : at;
  for (const m of seq.markers) if (m.f >= pivot) m.f += delta;
}

function expandLinked(seq: Sequence, ids: Iterable<string>, force?: boolean): Set<string> {
  const out = new Set(ids);
  if (!(force ?? seq.settings.linkedSelection)) return out;
  const groups = new Set<string>();
  for (const id of out) { const g = findItem(seq, id)?.item.linkGroup; if (g) groups.add(g); }
  if (groups.size) for (const t of seq.tracks) for (const i of t.items) if (i.linkGroup && groups.has(i.linkGroup)) out.add(i.id);
  return out;
}

const unlockedHits = (seq: Sequence, ids: Set<string>) => {
  const hits: { track: Track; item: TrackItem }[] = [];
  for (const id of ids) { const h = findItem(seq, id); if (h && !h.track.locked) hits.push(h); }
  return hits;
};

const seqOf = (p: Project) => activeSequence(p);
const targets = (seq: Sequence, kind?: "video" | "audio") =>
  seq.tracks.filter((t) => t.targeted && !t.locked && (!kind || t.kind === kind)).sort((a, b) => a.index - b.index);

// ---------- media + source edits ----------
export function addMedia(m: MediaRef): Command<void> {
  return { label: "import", run: (p) => { if (!p.media.some((x) => x.id === m.id)) p.media.push(m); } };
}
export function updateMedia(id: string, patch: Partial<MediaRef>): Command<void> {
  return { label: "update media", run: (p) => { const m = p.media.find((x) => x.id === id); if (m) Object.assign(m, patch); } };
}
export function removeMedia(id: string): Command<void> {
  return {
    label: "remove media",
    run: (p) => {
      p.media = p.media.filter((m) => m.id !== id);
      for (const s of p.sequences) for (const t of s.tracks) t.items = t.items.filter((i) => i.source?.mediaId !== id);
    },
  };
}

export type PlaceOpts = { mediaId: string; srcIn: Frames; length: Frames; at: Frames; videoTrackId?: string; audioTrackId?: string; video?: boolean; audio?: boolean };

/** Insert (`,`) or Overwrite (`.`) a source range into the sequence. Returns the new item ids. */
export function place(mode: "insert" | "overwrite", o: PlaceOpts): Command<string[]> {
  return {
    label: mode,
    run: (p) => {
      const seq = seqOf(p);
      const m = p.media.find((x) => x.id === o.mediaId);
      if (!m) throw new EditError("That clip isn't in the project.");
      if (o.length < 1) throw new EditError("Nothing marked to edit in.");
      const wantV = m.hasVideo && o.video !== false, wantA = m.hasAudio && o.audio !== false;
      const vt = wantV ? (o.videoTrackId ? seq.tracks.find((t) => t.id === o.videoTrackId) : targets(seq, "video")[0]) : undefined;
      const at = wantA ? (o.audioTrackId ? seq.tracks.find((t) => t.id === o.audioTrackId) : targets(seq, "audio")[0]) : undefined;
      if (!vt && !at) throw new EditError("No targeted, unlocked track for this clip. Target V1 or A1.");
      for (const t of [vt, at]) if (t?.locked) throw new EditError(`${t.name} is locked.`);
      const involved = new Set([vt?.id, at?.id].filter(Boolean) as string[]);
      const end = o.at + o.length;
      if (mode === "insert") {
        for (const t of [vt, at]) if (t) insertGap(t, o.at, o.length);
        rippleOthers(seq, involved, o.at, o.length);
        rippleMarkers(seq, o.at, o.length);
      } else {
        for (const t of [vt, at]) if (t) clearRange(t, o.at, end);
      }
      const link = vt && at ? newId("g") : undefined;
      const ids: string[] = [];
      if (vt) { const i = makeItem(seq, { media: m, stream: "video", start: o.at, end, srcIn: o.srcIn, linkGroup: link }); vt.items.push(i); ids.push(i.id); }
      if (at) { const i = makeItem(seq, { media: m, stream: "audio", start: o.at, end, srcIn: o.srcIn, linkGroup: link }); at.items.push(i); ids.push(i.id); }
      return ids;
    },
  };
}

/** Lift (`;`): remove sequence In..Out from targeted tracks, leaving a gap. Range is [a, b). */
export function lift(a: Frames, b: Frames): Command<void> {
  return { label: "lift", run: (p) => { const seq = seqOf(p); for (const t of targets(seq)) clearRange(t, a, b); } };
}

/** Extract (`'`): remove [a, b) from targeted tracks and close the gap. */
export function extract(a: Frames, b: Frames, label = "extract"): Command<void> {
  return {
    label,
    run: (p) => {
      const seq = seqOf(p);
      if (b <= a) throw new EditError("Mark an In and Out first.");
      const tt = targets(seq);
      if (!tt.length) throw new EditError("No targeted, unlocked tracks.");
      rippleOthers(seq, new Set(tt.map((t) => t.id)), a, a - b);
      for (const t of tt) { clearRange(t, a, b); shiftFrom(t, b, a - b); }
      rippleMarkers(seq, a, a - b, true);
    },
  };
}

/** Delete: remove the clips, leave the gap. */
export function clearItems(ids: string[]): Command<void> {
  return {
    label: "clear",
    run: (p) => {
      const seq = seqOf(p);
      const all = expandLinked(seq, ids);
      for (const t of seq.tracks) if (!t.locked) t.items = t.items.filter((i) => !all.has(i.id));
    },
  };
}

/** Shift+Delete: remove the clips and close the gap on their tracks (plus sync-locked tracks). */
export function rippleDelete(ids: string[]): Command<void> {
  return {
    label: "ripple delete",
    run: (p) => {
      const seq = seqOf(p);
      const hits = unlockedHits(seq, expandLinked(seq, ids));
      if (!hits.length) return;
      const a = Math.min(...hits.map((h) => h.item.start));
      const b = Math.max(...hits.map((h) => h.item.end));
      const gone = new Set(hits.map((h) => h.item.id));
      const involved = new Set(hits.map((h) => h.track.id));
      for (const t of seq.tracks) if (involved.has(t.id)) {
        t.items = t.items.filter((i) => !gone.has(i.id));
        if (t.items.some((i) => i.start < b && i.end > a)) throw new EditError("Ripple delete needs one continuous run of clips per track.");
      }
      rippleOthers(seq, involved, a, a - b);
      for (const t of seq.tracks) if (involved.has(t.id)) shiftFrom(t, b, a - b);
      rippleMarkers(seq, a, a - b);
    },
  };
}

/** Ripple-delete the empty gap that contains frame f on one track. */
export function rippleDeleteGap(trackId: string, f: Frames): Command<void> {
  return {
    label: "ripple delete gap",
    run: (p) => {
      const seq = seqOf(p);
      const t = seq.tracks.find((x) => x.id === trackId);
      if (!t || t.locked) throw new EditError("That track is locked.");
      if (itemAt(t, f)) throw new EditError("There's a clip there, not a gap.");
      const a = Math.max(0, ...t.items.filter((i) => i.end <= f).map((i) => i.end));
      const later = t.items.filter((i) => i.start > f);
      if (!later.length) throw new EditError("Nothing after the gap to close it.");
      const b = Math.min(...later.map((i) => i.start));
      rippleOthers(seq, new Set([t.id]), a, a - b);
      shiftFrom(t, b, a - b);
      rippleMarkers(seq, a, a - b);
    },
  };
}

/** Razor / Add Edit: cut at frame f on the given tracks (default: targeted; "all" = every unlocked track). */
export function razor(f: Frames, which: string[] | "all" | "targeted" = "targeted"): Command<number> {
  return {
    label: "add edit",
    run: (p) => {
      const seq = seqOf(p);
      const tracks = which === "all" ? seq.tracks.filter((t) => !t.locked)
        : which === "targeted" ? targets(seq)
        : seq.tracks.filter((t) => which.includes(t.id) && !t.locked);
      const hit = new Set<string>();
      for (const t of tracks) { const i = t.items.find((x) => x.start < f && f < x.end); if (i) hit.add(i.id); }
      const all = expandLinked(seq, hit);
      let n = 0;
      for (const t of seq.tracks) {
        if (t.locked) continue;
        const i = t.items.find((x) => x.start < f && f < x.end);
        if (i && all.has(i.id) && splitAt(t, f)) n++;
      }
      return n;
    },
  };
}

/** Drag-move clips by `delta` frames (and tracks). Overwrite by default; "insert" pushes content aside (Ctrl-drag). */
export function move(ids: string[], delta: Frames, opts: { videoTrackDelta?: number; audioTrackDelta?: number; mode?: "overwrite" | "insert" } = {}): Command<void> {
  return {
    label: opts.mode === "insert" ? "insert move" : "move",
    run: (p) => {
      const seq = seqOf(p);
      const hits = unlockedHits(seq, expandLinked(seq, ids));
      if (!hits.length) return;
      const minStart = Math.min(...hits.map((h) => h.item.start));
      const d = Math.max(delta, -minStart);
      const dest = new Map<string, Track>();
      for (const h of hits) {
        const td = h.track.kind === "video" ? opts.videoTrackDelta ?? 0 : opts.audioTrackDelta ?? 0;
        const t = seq.tracks.find((x) => x.kind === h.track.kind && x.index === h.track.index + td);
        if (!t) throw new EditError("There's no track there.");
        if (t.locked) throw new EditError(`${t.name} is locked.`);
        dest.set(h.item.id, t);
      }
      const moving = new Set(hits.map((h) => h.item.id));
      for (const h of hits) h.track.items = h.track.items.filter((i) => !moving.has(i.id));
      for (const h of hits) { h.item.start += d; h.item.end += d; }
      if (opts.mode === "insert") {
        const a = minStart + d;
        const span = Math.max(...hits.map((h) => h.item.end)) - a;
        const involved = new Set([...dest.values()].map((t) => t.id));
        for (const t of new Set(dest.values())) insertGap(t, a, span);
        rippleOthers(seq, involved, a, span);
      } else {
        for (const h of hits) clearRange(dest.get(h.item.id)!, h.item.start, h.item.end);
      }
      for (const h of hits) dest.get(h.item.id)!.items.push(h.item);
    },
  };
}

export const nudge = (ids: string[], d: Frames) => ({ ...move(ids, d), label: "nudge" });

export type TrimMode = "regular" | "ripple" | "roll";
type Edge = "start" | "end";

/**
 * Trim one edge of a clip (and the matching edge of its linked partners). The requested delta is
 * clamped to what the media, the neighbours and a 1-frame minimum allow. Returns the applied delta.
 */
export function trim(itemId: string, edge: Edge, delta: Frames, mode: TrimMode = "regular", opts: { linked?: boolean } = {}): Command<number> {
  return {
    label: mode === "regular" ? "trim" : `${mode} trim`,
    run: (p) => {
      const seq = seqOf(p);
      const main = findItem(seq, itemId);
      if (!main) throw new EditError("Clip not found.");
      if (main.track.locked) throw new EditError(`${main.track.name} is locked.`);
      const edgeAt = edge === "start" ? main.item.start : main.item.end;
      const ids = [...expandLinked(seq, [itemId], opts.linked)].filter((id) => {
        const h = findItem(seq, id)!; return (edge === "start" ? h.item.start : h.item.end) === edgeAt;
      });
      const hits = unlockedHits(seq, new Set(ids));
      let lo = Number.NEGATIVE_INFINITY, hi = Number.POSITIVE_INFINITY;
      const nb = new Map<string, TrackItem | null>();
      for (const { track: t, item: i } of hits) {
        const lim = srcLimit(p, seq, i);
        const len = lenOf(i);
        const prevEnd = Math.max(0, ...t.items.filter((x) => x !== i && x.end <= i.start).map((x) => x.end));
        const nextStart = Math.min(Number.POSITIVE_INFINITY, ...t.items.filter((x) => x !== i && x.start >= i.end).map((x) => x.start));
        if (mode === "roll") {
          const n = edge === "end" ? t.items.find((x) => x.start === i.end) ?? null : t.items.find((x) => x.end === i.start) ?? null;
          nb.set(i.id, n);
          if (edge === "end") {
            lo = Math.max(lo, 1 - len); hi = Math.min(hi, lim - i.srcIn - len);
            if (n) { hi = Math.min(hi, lenOf(n) - 1); lo = Math.max(lo, -n.srcIn); }
            else hi = Math.min(hi, nextStart - i.end);
          } else {
            lo = Math.max(lo, -i.srcIn); hi = Math.min(hi, len - 1);
            if (n) { lo = Math.max(lo, 1 - lenOf(n)); hi = Math.min(hi, srcLimit(p, seq, n) - n.srcIn - lenOf(n)); }
            else lo = Math.max(lo, prevEnd - i.start);
          }
        } else if (edge === "start") {
          lo = Math.max(lo, -i.srcIn); hi = Math.min(hi, len - 1);
          if (mode === "regular") lo = Math.max(lo, prevEnd - i.start);
        } else {
          lo = Math.max(lo, 1 - len); hi = Math.min(hi, lim - i.srcIn - len);
          if (mode === "regular") hi = Math.min(hi, nextStart - i.end);
        }
      }
      const d = Math.max(lo, Math.min(hi, delta));
      if (!d || !Number.isFinite(d)) return 0;
      const oldEnd = main.item.end;
      // ripple shift amount for content after the clip
      const s = mode === "ripple" ? (edge === "end" ? d : -d) : 0;
      if (s) rippleOthers(seq, new Set(hits.map((h) => h.track.id)), s > 0 ? oldEnd : oldEnd + s, s);
      for (const { track: t, item: i } of hits) {
        const iEnd = i.end;
        if (mode === "roll") {
          const n = nb.get(i.id);
          if (edge === "end") { i.end += d; if (n) { n.start += d; n.srcIn += d; } }
          else { i.start += d; i.srcIn += d; if (n) n.end += d; }
        } else if (mode === "ripple") {
          if (edge === "end") i.end += d; else { i.srcIn += d; i.end -= d; }
          shiftFrom(t, iEnd, s, new Set([i.id]));
        } else if (edge === "start") { i.start += d; i.srcIn += d; }
        else i.end += d;
      }
      if (s) rippleMarkers(seq, s > 0 ? oldEnd : oldEnd + s, s);
      return d;
    },
  };
}

/** Slip (Y): move the source under a clip without moving the clip. */
export function slip(itemId: string, delta: Frames): Command<number> {
  return {
    label: "slip",
    run: (p) => {
      const seq = seqOf(p);
      const hits = unlockedHits(seq, expandLinked(seq, [itemId]));
      if (!hits.length) throw new EditError("Clip is locked or missing.");
      let lo = Number.NEGATIVE_INFINITY, hi = Number.POSITIVE_INFINITY;
      for (const { item: i } of hits) { lo = Math.max(lo, -i.srcIn); hi = Math.min(hi, srcLimit(p, seq, i) - i.srcIn - lenOf(i)); }
      const d = Math.max(lo, Math.min(hi, delta));
      if (!d || !Number.isFinite(d)) return 0;
      for (const { item: i } of hits) i.srcIn += d;
      return d;
    },
  };
}

/** Slide (U): move a clip along its track; the neighbours' edges follow so nothing else moves. */
export function slide(itemId: string, delta: Frames): Command<number> {
  return {
    label: "slide",
    run: (p) => {
      const seq = seqOf(p);
      const hits = unlockedHits(seq, expandLinked(seq, [itemId]));
      if (!hits.length) throw new EditError("Clip is locked or missing.");
      let lo = Number.NEGATIVE_INFINITY, hi = Number.POSITIVE_INFINITY;
      const nbs = hits.map(({ track: t, item: i }) => {
        const prev = t.items.find((x) => x.end === i.start) ?? null;
        const next = t.items.find((x) => x.start === i.end) ?? null;
        if (prev) { lo = Math.max(lo, 1 - lenOf(prev)); hi = Math.min(hi, srcLimit(p, seq, prev) - prev.srcIn - lenOf(prev)); }
        else lo = Math.max(lo, Math.max(0, ...t.items.filter((x) => x.end <= i.start).map((x) => x.end)) - i.start);
        if (next) { hi = Math.min(hi, lenOf(next) - 1); lo = Math.max(lo, -next.srcIn); }
        else hi = Math.min(hi, Math.min(Number.POSITIVE_INFINITY, ...t.items.filter((x) => x.start >= i.end).map((x) => x.start)) - i.end);
        return { i, prev, next };
      });
      const d = Math.max(lo, Math.min(hi, delta));
      if (!d || !Number.isFinite(d)) return 0;
      for (const { i, prev, next } of nbs) {
        i.start += d; i.end += d;
        if (prev) prev.end += d;
        if (next) { next.start += d; next.srcIn += d; }
      }
      return d;
    },
  };
}

/** Q / W: ripple-trim the previous / next edit on the targeted tracks to the playhead. Returns the new playhead. */
export function rippleTrimToPlayhead(dir: "prev" | "next", playhead: Frames): Command<Frames> {
  return {
    label: dir === "prev" ? "ripple trim previous edit" : "ripple trim next edit",
    run: (p) => {
      const seq = seqOf(p);
      const under = targets(seq).map((t) => itemAt(t, playhead)).filter((i): i is TrackItem => !!i);
      if (!under.length) throw new EditError("No clip under the playhead on the targeted tracks.");
      if (dir === "prev") {
        const edit = Math.max(...under.map((i) => i.start));
        if (edit === playhead) return playhead;
        extract(edit, playhead).run(p);
        return edit;
      }
      const edit = Math.min(...under.map((i) => i.end));
      extract(playhead, edit).run(p);
      return playhead;
    },
  };
}

/** E: move the nearest edge of the selected clip to the playhead (regular trim). */
export function extendEditToPlayhead(itemId: string, playhead: Frames): Command<number> {
  return {
    label: "extend edit",
    run: (p) => {
      const h = findItem(seqOf(p), itemId);
      if (!h) throw new EditError("Select a clip first.");
      const { start, end } = h.item;
      const edge: Edge = playhead >= end || (playhead > start && playhead - start > end - playhead) ? "end" : "start";
      return trim(itemId, edge, playhead - (edge === "end" ? end : start), "regular").run(p);
    },
  };
}

export function setLinked(ids: string[], linked: boolean): Command<void> {
  return {
    label: linked ? "link" : "unlink",
    run: (p) => {
      const seq = seqOf(p);
      const all = expandLinked(seq, ids, true);
      const g = newId("g");
      for (const t of seq.tracks) for (const i of t.items) if (all.has(i.id)) {
        if (linked) i.linkGroup = g; else delete i.linkGroup;
      }
    },
  };
}

export function setEnabled(ids: string[], enabled?: boolean): Command<void> {
  return {
    label: "enable",
    run: (p) => {
      const seq = seqOf(p);
      const all = expandLinked(seq, ids);
      const hits = unlockedHits(seq, all);
      const v = enabled ?? !hits.every((h) => h.item.enabled);
      for (const h of hits) h.item.enabled = v;
    },
  };
}

// ---------- tracks, markers, in/out ----------
type TrackFlag = "locked" | "syncLock" | "targeted" | "enabled" | "muted" | "solo";
export function setTrackFlag(trackId: string, flag: TrackFlag, value?: boolean, allOfKind = false): Command<void> {
  return {
    label: `track ${flag}`,
    run: (p) => {
      const seq = seqOf(p);
      const t0 = seq.tracks.find((t) => t.id === trackId);
      if (!t0) return;
      const v = value ?? !t0[flag];
      for (const t of allOfKind ? seq.tracks.filter((x) => x.kind === t0.kind) : [t0]) {
        t[flag] = v;
        if (flag === "locked" && v) t.targeted = false;
        if (flag === "targeted" && v && t.locked) t.targeted = false;
      }
    },
  };
}

export function setTrackValue(trackId: string, key: "volumeDb" | "pan" | "height" | "name", value: number | string): Command<void> {
  return {
    label: `track ${key}`,
    run: (p) => { const t = seqOf(p).tracks.find((x) => x.id === trackId); if (t) (t as unknown as Record<string, unknown>)[key] = value; },
  };
}

export function addTrack(kind: "video" | "audio"): Command<string> {
  return {
    label: `add ${kind} track`,
    run: (p) => {
      const seq = seqOf(p);
      const n = seq.tracks.filter((t) => t.kind === kind).length;
      const t = makeTrack(kind, n);
      t.targeted = false;
      seq.tracks.push(t);
      return t.id;
    },
  };
}

export function removeTrack(trackId: string): Command<void> {
  return {
    label: "delete track",
    run: (p) => {
      const seq = seqOf(p);
      const t = seq.tracks.find((x) => x.id === trackId);
      if (!t) return;
      if (seq.tracks.filter((x) => x.kind === t.kind).length <= 1) throw new EditError(`A sequence keeps at least one ${t.kind} track.`);
      seq.tracks = seq.tracks.filter((x) => x.id !== trackId);
      seq.tracks.filter((x) => x.kind === t.kind).sort((a, b) => a.index - b.index).forEach((x, k) => {
        x.index = k;
        if (/^[VA]\d+$/.test(x.name)) x.name = `${x.kind === "video" ? "V" : "A"}${k + 1}`;
      });
    },
  };
}

export function addMarker(f: Frames, o: { name?: string; color?: MarkerColor; comment?: string } = {}): Command<string> {
  return {
    label: "add marker",
    run: (p) => {
      const seq = seqOf(p);
      const id = newId("m");
      seq.markers = seq.markers.filter((m) => m.f !== f);
      seq.markers.push({ id, f, name: o.name ?? "", color: o.color ?? "green", ...(o.comment ? { comment: o.comment } : {}) });
      seq.markers.sort((a, b) => a.f - b.f);
      return id;
    },
  };
}

export function removeMarker(id: string): Command<void> {
  return { label: "clear marker", run: (p) => { const s = seqOf(p); s.markers = s.markers.filter((m) => m.id !== id); } };
}

export function updateMarker(id: string, patch: Partial<{ name: string; color: MarkerColor; comment: string }>): Command<void> {
  return { label: "edit marker", run: (p) => { const m = seqOf(p).markers.find((x) => x.id === id); if (m) Object.assign(m, patch); } };
}

/** Sequence In/Out (inclusive). `null` clears; `undefined` leaves it. */
export function setInOut(inPoint?: Frames | null, outPoint?: Frames | null): Command<void> {
  return {
    label: "mark",
    run: (p) => {
      const s = seqOf(p);
      if (inPoint === null) delete s.inPoint; else if (inPoint !== undefined) s.inPoint = Math.max(0, inPoint);
      if (outPoint === null) delete s.outPoint; else if (outPoint !== undefined) s.outPoint = Math.max(0, outPoint);
      if (s.inPoint !== undefined && s.outPoint !== undefined && s.outPoint < s.inPoint) {
        if (inPoint !== undefined && inPoint !== null) delete s.outPoint; else delete s.inPoint;
      }
    },
  };
}

export function setSequenceSetting(key: "snapping" | "linkedSelection" | "rippleMarkers", value: boolean): Command<void> {
  return { label: key, run: (p) => { seqOf(p).settings[key] = value; } };
}

export function setSequenceFormat(o: Partial<Pick<Sequence, "width" | "height" | "rate" | "name">>): Command<void> {
  return {
    label: "sequence settings",
    run: (p) => {
      const s = seqOf(p);
      const empty = s.tracks.every((t) => !t.items.length);
      if (o.rate && !empty && (o.rate.num !== s.rate.num || o.rate.den !== s.rate.den)) {
        throw new EditError("Change the frame rate before any clips are on the timeline.");
      }
      Object.assign(s, o);
    },
  };
}

export function renameProject(name: string): Command<void> {
  return { label: "rename", run: (p) => { p.name = name.trim() || p.name; } };
}

// ---------- params, keyframes, effects, transitions ----------
/** Param paths: "motion.x", "opacity", "volume", "pan", "fx:<effectId>:<key>". */
export function getParam(i: TrackItem, path: string): Param | undefined {
  if (path.startsWith("motion.")) return i.motion[path.slice(7) as keyof TrackItem["motion"]];
  if (path === "opacity") return i.opacity.value;
  if (path === "volume") return i.audio?.volumeDb;
  if (path === "pan") return i.audio?.pan;
  if (path.startsWith("fx:")) { const [, id, key] = path.split(":"); return i.effects.find((e) => e.id === id)?.params[key]; }
  return undefined;
}

function putParam(i: TrackItem, path: string, v: Param) {
  if (path.startsWith("motion.")) i.motion[path.slice(7) as keyof TrackItem["motion"]] = v;
  else if (path === "opacity") i.opacity.value = v;
  else if (path === "volume" && i.audio) i.audio.volumeDb = v;
  else if (path === "pan" && i.audio) i.audio.pan = v;
  else if (path.startsWith("fx:")) {
    const [, id, key] = path.split(":");
    const e = i.effects.find((x) => x.id === id);
    if (e) e.params[key] = v;
  } else throw new EditError(`Unknown parameter ${path}`);
}

/** Source-anchored frame for a timeline frame inside an item. */
export const srcFrameOf = (i: TrackItem, timelineF: Frames) => i.srcIn + (timelineF - i.start);
export const timelineFrameOf = (i: TrackItem, srcF: Frames) => i.start + (srcF - i.srcIn);

function withItem<R>(p: Project, itemId: string, fn: (i: TrackItem, t: Track) => R): R {
  const h = findItem(seqOf(p), itemId);
  if (!h) throw new EditError("Clip not found.");
  if (h.track.locked) throw new EditError(`${h.track.name} is locked.`);
  return fn(h.item, h.track);
}

/** Set a value at timeline frame f. Animated params get a keyframe there; static ones just change. */
export function setParam(itemId: string, path: string, value: number, f: Frames): Command<void> {
  return {
    label: `set ${path}`,
    run: (p) => withItem(p, itemId, (i) => {
      const cur = getParam(i, path);
      if (!cur) throw new EditError(`No ${path} on this clip.`);
      putParam(i, path, setValueAt(cur, srcFrameOf(i, f), value));
    }),
  };
}

/** Stopwatch: start animating (key at f with the current value) or stop (drop all keys, keep the value at f). */
export function toggleAnimation(itemId: string, path: string, f: Frames): Command<void> {
  return {
    label: "toggle animation",
    run: (p) => withItem(p, itemId, (i) => {
      const cur = getParam(i, path);
      if (!cur) throw new EditError(`No ${path} on this clip.`);
      const sf = srcFrameOf(i, f);
      putParam(i, path, isAnimated(cur) ? { value: evalParam(cur, sf) } : upsertKeyframe({ value: cur.value }, sf, cur.value));
    }),
  };
}

export function addKeyframe(itemId: string, path: string, f: Frames, value?: number): Command<void> {
  return {
    label: "add keyframe",
    run: (p) => withItem(p, itemId, (i) => {
      const cur = getParam(i, path);
      if (!cur) throw new EditError(`No ${path} on this clip.`);
      const sf = srcFrameOf(i, f);
      putParam(i, path, upsertKeyframe(cur, sf, value ?? evalParam(cur, sf)));
    }),
  };
}

export function removeKeyframe(itemId: string, path: string, f: Frames): Command<void> {
  return {
    label: "remove keyframe",
    run: (p) => withItem(p, itemId, (i) => {
      const cur = getParam(i, path);
      if (cur) putParam(i, path, removeKeyframeAt(cur, srcFrameOf(i, f)));
    }),
  };
}

export function setKeyframeInterp(itemId: string, path: string, f: Frames, interp: Keyframe["interp"]): Command<void> {
  return {
    label: "keyframe interpolation",
    run: (p) => withItem(p, itemId, (i) => {
      const k = getParam(i, path)?.keyframes?.find((x) => x.f === srcFrameOf(i, f));
      if (k) k.interp = interp;
    }),
  };
}

export function setBlend(itemId: string, blend: BlendMode): Command<void> {
  return { label: "blend mode", run: (p) => withItem(p, itemId, (i) => { i.opacity.blend = blend; }) };
}

export function setGain(ids: string[], gainDb: number): Command<void> {
  return {
    label: "audio gain",
    run: (p) => { for (const h of unlockedHits(seqOf(p), new Set(ids))) if (h.item.audio) h.item.audio.gainDb = gainDb; },
  };
}

export function addEffect(itemId: string, type: EffectType): Command<string> {
  return {
    label: "add effect",
    run: (p) => withItem(p, itemId, (i, t) => {
      if (t.kind !== "video") throw new EditError("Video effects go on video clips.");
      const fx = makeEffect(type);
      i.effects.push(fx);
      return fx.id;
    }),
  };
}

export function removeEffect(itemId: string, effectId: string): Command<void> {
  return { label: "remove effect", run: (p) => withItem(p, itemId, (i) => { i.effects = i.effects.filter((e) => e.id !== effectId); }) };
}

export function toggleEffect(itemId: string, effectId: string): Command<void> {
  return { label: "toggle effect", run: (p) => withItem(p, itemId, (i) => { const e = i.effects.find((x) => x.id === effectId); if (e) e.enabled = !e.enabled; }) };
}

export function reorderEffect(itemId: string, effectId: string, toIndex: number): Command<void> {
  return {
    label: "reorder effect",
    run: (p) => withItem(p, itemId, (i) => {
      const k = i.effects.findIndex((e) => e.id === effectId);
      if (k < 0) return;
      const [e] = i.effects.splice(k, 1);
      i.effects.splice(Math.max(0, Math.min(i.effects.length, toIndex)), 0, e);
    }),
  };
}

export function setTransition(itemId: string, side: "in" | "out", t: { type: TransitionType; duration: Frames; align?: Transition["align"] } | null): Command<void> {
  return {
    label: t ? "add transition" : "remove transition",
    run: (p) => withItem(p, itemId, (i) => {
      const key = side === "in" ? "transitionIn" : "transitionOut";
      if (!t) { delete i[key]; return; }
      const dur = Math.max(1, Math.min(t.duration, lenOf(i)));
      i[key] = { type: t.type, duration: dur, align: t.align ?? "start" };
    }),
  };
}

/** New adjustment layer at [at, at+len) on the lowest video track above V1 that is free there (adds a track if needed). */
export function addAdjustmentLayer(at: Frames, len: Frames): Command<string> {
  return {
    label: "new adjustment layer",
    run: (p) => {
      const seq = seqOf(p);
      let t = videoTracks(seq).find((x) => x.index > 0 && !x.locked && !x.items.some((i) => i.start < at + len && i.end > at));
      if (!t) { const id = addTrack("video").run(p); t = seq.tracks.find((x) => x.id === id)!; }
      const it = makeItem(seq, { kind: "adjustment", start: at, end: at + len });
      t.items.push(it);
      return it.id;
    },
  };
}

export type ClipboardEntry = { kind: "video" | "audio"; trackIndex: number; offset: Frames; item: TrackItem };

/** Copy entries for the selection: track kind/index and offset from the earliest start. */
export function copyItems(seq: Sequence, ids: string[]): ClipboardEntry[] {
  const hits = [...expandLinked(seq, ids)].map((id) => findItem(seq, id)).filter((h): h is { track: Track; item: TrackItem } => !!h);
  if (!hits.length) return [];
  const a = Math.min(...hits.map((h) => h.item.start));
  return hits.map((h) => ({ kind: h.track.kind, trackIndex: h.track.index, offset: h.item.start - a, item: structuredClone(h.item) }));
}

/** Ctrl+V (overwrite) / Ctrl+Shift+V (insert) at frame `at`, onto the same tracks. Returns new ids. */
export function pasteItems(entries: ClipboardEntry[], at: Frames, mode: "overwrite" | "insert" = "overwrite"): Command<string[]> {
  return {
    label: mode === "insert" ? "paste insert" : "paste",
    run: (p) => {
      const seq = seqOf(p);
      if (!entries.length) throw new EditError("Nothing to paste.");
      const dest = entries.map((e) => {
        const t = seq.tracks.find((x) => x.kind === e.kind && x.index === e.trackIndex);
        if (!t) throw new EditError(`There's no ${e.kind === "video" ? "V" : "A"}${e.trackIndex + 1} track to paste onto.`);
        if (t.locked) throw new EditError(`${t.name} is locked.`);
        return t;
      });
      const span = Math.max(...entries.map((e) => e.offset + (e.item.end - e.item.start)));
      if (mode === "insert") {
        const involved = new Set(dest.map((t) => t.id));
        for (const t of new Set(dest)) insertGap(t, at, span);
        rippleOthers(seq, involved, at, span);
      }
      const groups = new Map<string, string>();
      const ids: string[] = [];
      entries.forEach((e, k) => {
        const it = structuredClone(e.item);
        const len = it.end - it.start;
        it.id = newId("i");
        it.start = at + e.offset; it.end = it.start + len;
        if (it.linkGroup) { if (!groups.has(it.linkGroup)) groups.set(it.linkGroup, newId("g")); it.linkGroup = groups.get(it.linkGroup); }
        if (mode === "overwrite") clearRange(dest[k], it.start, it.end);
        dest[k].items.push(it);
        ids.push(it.id);
      });
      return ids;
    },
  };
}

/** Run several commands as one undo step. */
export function batch(label: string, cmds: Command[]): Command<unknown[]> {
  return { label, run: (p) => cmds.map((c) => c.run(p)) };
}
