"use client";
/** Every keyboard action and toolbar button goes through `runAction`, so keys, buttons and menus behave the same. */
import type { Frames, MediaRef, Project, Sequence, TrackItem } from "@/lib/editor/model";
import { activeSequence, findItem, fpsOf, itemAt, mediaLengthIn, sequenceEnd, videoTracks, audioTracks } from "@/lib/editor/model";
import * as C from "@/lib/editor/commands";
import { resolveThreePoint } from "@/lib/editor/three-point";
import type { EditorStore, PanelId, ToolId, Workspace } from "./store";
import type { Player } from "./player";
import { previewHash } from "./player";

export type Ctx = {
  store: EditorStore;
  player: Player;
  token: string;
  hoverPanel: () => PanelId | null;
  kHeld: () => boolean;
  save: (autosave?: boolean) => Promise<void>;
  openImport: () => void;
  queueExport: () => void;
  focusBinSearch: () => void;
  newProject: () => void;
};

export const api = (token: string, path: string, init?: RequestInit) =>
  fetch(path, { ...init, headers: { authorization: `Bearer ${token}`, ...(init?.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...init?.headers } });

const seqOf = (s: EditorStore) => activeSequence(s.state.project);
const fpsNow = (s: EditorStore) => fpsOf(seqOf(s).rate);
export const sourceMedia = (s: EditorStore): MediaRef | undefined => s.state.project.media.find((m) => m.id === s.state.sourceId);

function editPoints(seq: Sequence, targetedOnly: boolean): number[] {
  const pts = new Set<number>([0]);
  for (const t of seq.tracks) {
    if (targetedOnly && !t.targeted) continue;
    for (const i of t.items) { pts.add(i.start); pts.add(i.end); }
  }
  return [...pts].sort((a, b) => a - b);
}

function setPlayhead(s: EditorStore, f: Frames) {
  const end = Math.max(0, sequenceEnd(seqOf(s)) + 600);
  s.set({ playhead: Math.max(0, Math.min(end, Math.round(f))), rate: 0 });
}

/** Topmost item at the playhead on targeted tracks (video first). */
function itemUnderPlayhead(seq: Sequence, f: Frames, kind?: "video" | "audio"): TrackItem | null {
  const vs = [...videoTracks(seq)].reverse(), as = audioTracks(seq);
  for (const t of [...(kind !== "audio" ? vs : []), ...(kind !== "video" ? as : [])]) {
    if (!t.targeted) continue;
    const i = itemAt(t, f);
    if (i) return i;
  }
  return null;
}

/** Nearest cut (or clip edge) to f on targeted tracks of a kind: returns the item and which side to put the transition on. */
function nearestEdge(seq: Sequence, f: Frames, kind: "video" | "audio"): { item: TrackItem; side: "in" | "out" } | null {
  let best: { item: TrackItem; side: "in" | "out"; d: number } | null = null;
  for (const t of seq.tracks) {
    if (t.kind !== kind || !t.targeted || t.locked) continue;
    for (const i of t.items) {
      const dIn = Math.abs(i.start - f), dOut = Math.abs(i.end - f);
      const hasNext = t.items.some((x) => x.start === i.end);
      if (!best || dIn < best.d) best = { item: i, side: "in", d: dIn };
      if (!hasNext && dOut < best.d) best = { item: i, side: "out", d: dOut };
    }
  }
  return best;
}

export function shuttle(s: EditorStore, dir: 1 | -1, fine = false) {
  const src = s.state.focus === "source";
  const r = src ? s.state.sourceRate : s.state.rate;
  let n: number;
  if (fine) n = dir > 0 ? Math.min(8, Math.max(r, 0) + 0.5) : Math.max(-8, Math.min(r, 0) - 0.5);
  else if (dir > 0) n = r <= 0 ? 1 : Math.min(8, r * 2);
  else n = r >= 0 ? -1 : Math.max(-8, r * 2);
  s.set(src ? { sourceRate: n } : { rate: n });
}

export function placeFromSource(ctx: Ctx, mode: "insert" | "overwrite", at?: Frames, o: { video?: boolean; audio?: boolean; videoTrackId?: string; audioTrackId?: string } = {}) {
  const s = ctx.store;
  const m = sourceMedia(s);
  if (!m) return s.say("Open a clip in the Source monitor first (double-click it in the Project panel).", "error");
  const seq = seqOf(s);
  const r = resolveThreePoint({ srcIn: m.srcIn, srcOut: m.srcOut, seqIn: at ?? seq.inPoint, seqOut: at === undefined ? seq.outPoint : undefined, playhead: s.state.playhead, clipLen: mediaLengthIn(seq, m) });
  if (!r.ok) return s.say(r.error, "error");
  const ids = s.run(C.place(mode, { mediaId: m.id, srcIn: r.srcIn, length: r.length, at: r.seqIn, ...o }));
  if (ids) { s.set({ playhead: r.seqIn + r.length, selection: ids }); s.say(`${mode === "insert" ? "Inserted" : "Overwrote"} ${r.length} frames of ${m.name}`); }
}

export async function renderPreview(ctx: Ctx) {
  const s = ctx.store;
  const p = s.state.project, seq = seqOf(s);
  const inOut = seq.inPoint !== undefined && seq.outPoint !== undefined;
  const a = inOut ? seq.inPoint! : 0, b = inOut ? seq.outPoint! + 1 : sequenceEnd(seq);
  if (b <= a) return s.say("Nothing to render.", "error");
  const r = await api(ctx.token, "/api/editor/jobs", { method: "POST", body: JSON.stringify({ kind: "preview", project: p, hash: previewHash(p, a, b) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return s.say(j.error ?? "Couldn't start the preview render.", "error");
  s.say(inOut ? "Rendering a preview of In to Out…" : "Rendering a preview of the whole sequence…");
}

export async function normalizeGain(ctx: Ctx, ids: string[]) {
  const s = ctx.store;
  const seq = seqOf(s);
  for (const id of ids) {
    const h = findItem(seq, id);
    if (!h?.item.audio || h.item.source?.type !== "media") continue;
    const m = s.state.project.media.find((x) => x.id === h.item.source!.mediaId);
    if (!m?.peaks) { s.say(`The waveform for ${h.item.name} isn't ready yet.`, "error"); continue; }
    const r = await api(ctx.token, `/api/editor/media/${m.id}?kind=peaks`);
    if (!r.ok) continue;
    const pk = new Int8Array(await r.arrayBuffer());
    const fps = fpsOf(seq.rate);
    const a = Math.floor((h.item.srcIn / fps) * m.peaks), b = Math.ceil(((h.item.srcIn + h.item.end - h.item.start) / fps) * m.peaks);
    let mx = 1;
    for (let k = a * 2; k < Math.min(pk.length, b * 2); k++) mx = Math.max(mx, Math.abs(pk[k]));
    const peakDb = 20 * Math.log10(mx / 127);
    s.run(C.setGain([id], Math.round((-1 - peakDb) * 10) / 10));
    s.say(`Normalized ${h.item.name}: peak ${peakDb.toFixed(1)} dB → −1 dB`);
  }
}

export function runAction(ctx: Ctx, action: string): boolean {
  const s = ctx.store;
  const st = s.state;
  const seq = seqOf(s);
  const f = st.playhead;
  const sel = st.selection;
  const src = st.focus === "source";
  const m = sourceMedia(s);
  const step = (d: number) => {
    if (src) s.set({ sourceFrame: Math.max(0, Math.min((m ? mediaLengthIn(seq, m) : 1) - 1, st.sourceFrame + d)), sourceRate: 0 });
    else setPlayhead(s, f + d);
  };
  if (action.startsWith("tool:")) { s.set({ tool: action.slice(5) as ToolId }); return true; }
  if (action.startsWith("focus:")) {
    const pnl = action.slice(6) as PanelId;
    s.set({ focus: pnl, ...(pnl === "source" || pnl === "controls" ? { topLeftTab: pnl } : {}), ...(pnl === "bin" ? { bottomLeftTab: "project" as const } : pnl === "effects" ? { bottomLeftTab: "effects" as const } : {}) });
    return true;
  }
  if (action.startsWith("ws:")) {
    const w = action.slice(3);
    if (w === "reset") { localStorage.removeItem("darkhorse.editor.layout.v1"); window.dispatchEvent(new Event("dh-editor-layout-reset")); s.set({ workspace: "edit", topLeftTab: "source", controlsTab: "clip", bottomLeftTab: "project", maximized: null, audioH: 46, videoH: 46 }); return true; }
    const ws = w as Workspace;
    s.set({ workspace: ws, maximized: null,
      ...(ws === "color" ? { topLeftTab: "controls" as const, controlsTab: "color" as const } : ws === "audio" ? { topLeftTab: "controls" as const, controlsTab: "audio" as const, audioH: 72 } : { topLeftTab: "source" as const, controlsTab: "clip" as const, audioH: 46 }) });
    window.dispatchEvent(new CustomEvent("dh-editor-workspace", { detail: ws }));
    return true;
  }
  switch (action) {
    // ---------- transport ----------
    case "play":
      if (src) s.set({ sourceRate: st.sourceRate ? 0 : 1 }); else s.set({ rate: st.rate ? 0 : 1 });
      return true;
    case "shuttle+": if (ctx.kHeld()) step(1); else shuttle(s, 1); return true;
    case "shuttle-": if (ctx.kHeld()) step(-1); else shuttle(s, -1); return true;
    case "shuttle+fine": shuttle(s, 1, true); return true;
    case "shuttle-fine": shuttle(s, -1, true); return true;
    case "stop": s.set(src ? { sourceRate: 0 } : { rate: 0 }); return true;
    case "step+1": step(1); return true;
    case "step-1": step(-1); return true;
    case "step+5": step(5); return true;
    case "step-5": step(-5); return true;
    case "nextEdit": case "nextEditAny": { const n = editPoints(seq, action === "nextEdit").find((x) => x > f); if (n !== undefined) setPlayhead(s, n); return true; }
    case "prevEdit": case "prevEditAny": { const n = [...editPoints(seq, action === "prevEdit")].reverse().find((x) => x < f); if (n !== undefined) setPlayhead(s, n); return true; }
    case "home": if (src) s.set({ sourceFrame: 0, sourceRate: 0 }); else setPlayhead(s, 0); return true;
    case "end": if (src && m) s.set({ sourceFrame: mediaLengthIn(seq, m) - 1, sourceRate: 0 }); else setPlayhead(s, sequenceEnd(seq)); return true;
    case "playInOut": {
      if (src && m) { s.set({ sourceFrame: m.srcIn ?? 0, sourceRate: 1 }); return true; }
      const a = seq.inPoint ?? 0, b = seq.outPoint !== undefined ? seq.outPoint + 1 : sequenceEnd(seq);
      ctx.player.playRange(a, b); return true;
    }
    // ---------- marking ----------
    case "markIn": case "markOut": case "markClip": case "clearIn": case "clearOut": case "clearInOut": case "goIn": case "goOut": {
      if (src) {
        if (!m) return true;
        const len = mediaLengthIn(seq, m);
        if (action === "markIn") s.run(C.updateMedia(m.id, { srcIn: st.sourceFrame, ...(m.srcOut !== undefined && m.srcOut < st.sourceFrame ? { srcOut: undefined } : {}) }));
        if (action === "markOut") s.run(C.updateMedia(m.id, { srcOut: st.sourceFrame, ...(m.srcIn !== undefined && m.srcIn > st.sourceFrame ? { srcIn: undefined } : {}) }));
        if (action === "markClip") s.run(C.updateMedia(m.id, { srcIn: 0, srcOut: len - 1 }));
        if (action === "clearIn") s.run(C.updateMedia(m.id, { srcIn: undefined }));
        if (action === "clearOut") s.run(C.updateMedia(m.id, { srcOut: undefined }));
        if (action === "clearInOut") s.run(C.updateMedia(m.id, { srcIn: undefined, srcOut: undefined }));
        if (action === "goIn") s.set({ sourceFrame: m.srcIn ?? 0 });
        if (action === "goOut") s.set({ sourceFrame: m.srcOut ?? len - 1 });
        return true;
      }
      if (action === "markIn") s.run(C.setInOut(f));
      if (action === "markOut") s.run(C.setInOut(undefined, f));
      if (action === "markClip") { const it = itemUnderPlayhead(seq, f); if (it) s.run(C.setInOut(it.start, it.end - 1)); else s.say("No clip under the playhead on a targeted track.", "error"); }
      if (action === "clearIn") s.run(C.setInOut(null));
      if (action === "clearOut") s.run(C.setInOut(undefined, null));
      if (action === "clearInOut") s.run(C.setInOut(null, null));
      if (action === "goIn" && seq.inPoint !== undefined) setPlayhead(s, seq.inPoint);
      if (action === "goOut" && seq.outPoint !== undefined) setPlayhead(s, seq.outPoint);
      return true;
    }
    case "markSelection": {
      const its = sel.map((id) => findItem(seq, id)?.item).filter((x): x is TrackItem => !!x);
      if (its.length) s.run(C.setInOut(Math.min(...its.map((i) => i.start)), Math.max(...its.map((i) => i.end)) - 1));
      return true;
    }
    case "marker":
      if (src && m) { s.run(C.updateMedia(m.id, { markers: [...m.markers.filter((x) => x.f !== st.sourceFrame), { id: `m${Date.now().toString(36)}`, f: st.sourceFrame, name: "", color: "green" }] })); return true; }
      s.run(C.addMarker(f)); return true;
    case "nextMarker": { const n = seq.markers.find((x) => x.f > f); if (n) setPlayhead(s, n.f); return true; }
    case "prevMarker": { const n = [...seq.markers].reverse().find((x) => x.f < f); if (n) setPlayhead(s, n.f); return true; }
    case "clearMarker": { const n = seq.markers.find((x) => x.f === f); if (n) s.run(C.removeMarker(n.id)); else s.say("No marker at the playhead."); return true; }
    // ---------- editing ----------
    case "insert": placeFromSource(ctx, "insert"); return true;
    case "overwrite": placeFromSource(ctx, "overwrite"); return true;
    case "lift": case "extract": {
      if (seq.inPoint === undefined || seq.outPoint === undefined) { s.say("Mark a sequence In and Out first (I and O).", "error"); return true; }
      s.run(action === "lift" ? C.lift(seq.inPoint, seq.outPoint + 1) : C.extract(seq.inPoint, seq.outPoint + 1));
      if (action === "extract") s.set({ playhead: seq.inPoint });
      return true;
    }
    case "addEdit": { const n = s.run(C.razor(f, "targeted")); if (n === 0) s.say("Nothing to cut at the playhead on the targeted tracks."); return true; }
    case "addEditAll": s.run(C.razor(f, "all")); return true;
    case "rippleTrimPrev": { const n = s.run(C.rippleTrimToPlayhead("prev", f)); if (n !== undefined) s.set({ playhead: n }); return true; }
    case "rippleTrimNext": s.run(C.rippleTrimToPlayhead("next", f)); return true;
    case "extendEdit": if (!sel.length) s.say("Select a clip first.", "error"); else s.run(C.extendEditToPlayhead(sel[0], f)); return true;
    case "rippleDelete":
      if (sel.length) { s.run(C.rippleDelete(sel)); s.set({ selection: [] }); }
      else { const t = seq.tracks.filter((x) => x.targeted && !x.locked).sort((a, b) => (a.kind === b.kind ? a.index - b.index : a.kind === "video" ? -1 : 1))[0]; if (t) s.run(C.rippleDeleteGap(t.id, f)); }
      return true;
    case "clear": if (sel.length) { s.run(C.clearItems(sel)); s.set({ selection: [] }); } return true;
    case "nudge-1": case "nudge+1": case "nudge-5": case "nudge+5":
      if (sel.length) s.run(C.nudge(sel, Number(action.slice(5)))); return true;
    case "selectAtPlayhead": {
      const ids = seq.tracks.filter((t) => t.targeted).map((t) => itemAt(t, f)?.id).filter((x): x is string => !!x);
      s.set({ selection: ids, focus: "timeline" }); return true;
    }
    case "matchFrame": {
      const it = itemUnderPlayhead(seq, f, "video") ?? itemUnderPlayhead(seq, f);
      if (!it?.source) { s.say("No clip under the playhead to match.", "error"); return true; }
      s.set({ sourceId: it.source.mediaId, sourceFrame: it.srcIn + (f - it.start), topLeftTab: "source", focus: "source", sourceRate: 0 });
      return true;
    }
    case "gain": {
      const ids = sel.filter((id) => findItem(seq, id)?.item.audio);
      if (!ids.length) { s.say("Select an audio clip first.", "error"); return true; }
      const cur = findItem(seq, ids[0])!.item.audio!.gainDb;
      const v = window.prompt("Audio gain in dB (type N to normalize the peak to −1 dB):", String(cur));
      if (v === null) return true;
      if (/^n/i.test(v.trim())) void normalizeGain(ctx, ids);
      else if (Number.isFinite(Number(v))) s.run(C.setGain(ids, Math.max(-96, Math.min(24, Number(v)))));
      return true;
    }
    case "enable": if (sel.length) s.run(C.setEnabled(sel)); return true;
    case "link": {
      if (!sel.length) return true;
      const its = sel.map((id) => findItem(seq, id)?.item);
      const linked = its.some((i) => i?.linkGroup);
      s.run(C.setLinked(sel, !linked || sel.length > 1 && new Set(its.map((i) => i?.linkGroup)).size > 1));
      return true;
    }
    case "videoTransition": case "audioTransition": {
      const kind = action === "videoTransition" ? "video" : "audio";
      const e = nearestEdge(seq, f, kind);
      if (!e) { s.say(`No ${kind} edit on a targeted track.`, "error"); return true; }
      s.run(C.setTransition(e.item.id, e.side, { type: kind === "video" ? "cross-dissolve" : "audio-constant-power", duration: Math.round(fpsNow(s)), align: "center" }));
      return true;
    }
    case "transitionsSelection":
      if (!sel.length) return true;
      s.run(C.batch("apply transitions", sel.map((id) => {
        const h = findItem(seq, id);
        return C.setTransition(id, "in", { type: h?.track.kind === "audio" ? "audio-constant-power" : "cross-dissolve", duration: Math.round(fpsNow(s)), align: "center" });
      })));
      return true;
    case "renderPreview": void renderPreview(ctx); return true;
    case "snap": s.run(C.setSequenceSetting("snapping", !seq.settings.snapping)); s.say(`Snapping ${!seq.settings.snapping ? "on" : "off"}`); return true;
    // ---------- view ----------
    case "zoomIn": case "zoomOut": {
      const k = action === "zoomIn" ? 1.5 : 1 / 1.5;
      const ppf = Math.max(0.005, Math.min(40, st.pxPerFrame * k));
      const view = viewW();
      const anchorX = (f - st.scroll) * st.pxPerFrame;
      const ax = anchorX >= 0 && anchorX <= view ? anchorX : view / 2;
      s.set({ pxPerFrame: ppf, scroll: Math.max(0, f - ax / ppf) });
      return true;
    }
    case "zoomFit": {
      const end = Math.max(30, sequenceEnd(seq));
      s.set({ pxPerFrame: Math.max(0.005, Math.min(40, (viewW() - 20) / end)), scroll: 0 });
      return true;
    }
    case "videoTaller": s.set({ videoH: Math.min(160, st.videoH + 12) }); return true;
    case "videoShorter": s.set({ videoH: Math.max(26, st.videoH - 12) }); return true;
    case "audioTaller": s.set({ audioH: Math.min(160, st.audioH + 12) }); return true;
    case "audioShorter": s.set({ audioH: Math.max(26, st.audioH - 12) }); return true;
    case "pageRight": s.set({ scroll: st.scroll + viewW() / st.pxPerFrame }); return true;
    case "pageLeft": s.set({ scroll: Math.max(0, st.scroll - viewW() / st.pxPerFrame) }); return true;
    case "maximize": { const pnl = ctx.hoverPanel() ?? st.focus; s.set({ maximized: st.maximized ? null : pnl }); return true; }
    case "maximizeFocused": s.set({ maximized: st.maximized ? null : st.focus }); return true;
    // ---------- file / edit ----------
    case "save": void ctx.save(); return true;
    case "open": s.set({ projectsOpen: true }); return true;
    case "newProject": ctx.newProject(); return true;
    case "import": ctx.openImport(); return true;
    case "export": s.set({ exportOpen: true }); return true;
    case "queueExport": ctx.queueExport(); return true;
    case "undo": s.undo(); return true;
    case "redo": s.redo(); return true;
    case "copy": case "cut": {
      if (!sel.length) return true;
      s.set({ clipboard: C.copyItems(seq, sel).map((e) => ({ kind: e.kind, trackIndex: e.trackIndex, offset: e.offset, item: e.item })) });
      if (action === "cut") { s.run(C.clearItems(sel)); s.set({ selection: [] }); }
      s.say(action === "cut" ? "Cut" : "Copied");
      return true;
    }
    case "paste": case "pasteInsert": {
      if (!st.clipboard?.length) { s.say("Nothing copied yet."); return true; }
      const ids = s.run(C.pasteItems(st.clipboard as C.ClipboardEntry[], f, action === "paste" ? "overwrite" : "insert"));
      if (ids) {
        const len = Math.max(...(st.clipboard as C.ClipboardEntry[]).map((e) => e.offset + e.item.end - e.item.start));
        s.set({ selection: ids, playhead: f + len });
      }
      return true;
    }
    case "selectAll": s.set({ selection: seq.tracks.flatMap((t) => t.items.map((i) => i.id)) }); return true;
    case "deselect": s.set({ selection: [] }); return true;
    case "find": ctx.focusBinSearch(); return true;
    case "help": s.set({ helpOpen: !st.helpOpen }); return true;
    case "escape":
      if (st.helpOpen || st.exportOpen || st.projectsOpen) s.set({ helpOpen: false, exportOpen: false, projectsOpen: false });
      else if (st.maximized) s.set({ maximized: null });
      else if (st.drag) s.set({ drag: null, snapAt: null });
      else s.set({ selection: [] });
      return true;
  }
  return false;
}

/** Width of the timeline lanes in px (set by the timeline on resize). */
let laneWidth = 800;
export const setViewW = (w: number) => { laneWidth = w; };
export const viewW = () => laneWidth;

export const projectOf = (s: EditorStore): Project => s.state.project;
