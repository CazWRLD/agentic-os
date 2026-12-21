// Unit tests for the video editor's timeline engine (lib/editor/*): tracks, clips, insert/overwrite,
// lift/extract, ripple, razor, trims (regular/ripple/roll), slip/slide, Q/W/E, snapping, keyframes,
// timecode, three-point resolution and undo/redo.
// Run: node scripts/test_editor.mjs   (Node 22.6+; strips the TypeScript types itself)

import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(root, ".tmp-editor-"));
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

try {
  for (const f of readdirSync(join(root, "lib", "editor")).filter((x) => x.endsWith(".ts"))) {
    writeFileSync(join(dir, f), readFileSync(join(root, "lib", "editor", f), "utf8").replace(/from "\.\/([\w-]+)"/g, 'from "./$1.ts"'));
  }
  const imp = (m) => import(pathToFileURL(join(dir, `${m}.ts`)).href);
  const M = await imp("model");
  const C = await imp("commands");
  const K = await imp("keyframes");
  const S = await imp("snapping");
  const T = await imp("timecode");
  const P = await imp("three-point");

  // ---------- fixtures ----------
  const media = (id, sec = 100, o = {}) => ({
    id, name: `${id}.mp4`, path: `C:/m/${id}.mp4`, rate: { num: 30, den: 1 }, durationFrames: sec * 30, durationSec: sec,
    width: 1920, height: 1080, hasVideo: true, hasAudio: true, markers: [], ...o,
  });
  const fresh = () => {
    let p = M.createProject("t");
    p = C.apply(p, C.addMedia(media("a"))).project;
    p = C.apply(p, C.addMedia(media("b"))).project;
    p = C.apply(p, C.addMedia(media("short", 2))).project;
    return p;
  };
  const run = (p, cmd) => C.apply(p, cmd);
  const seq = (p) => M.activeSequence(p);
  const V = (p, k = 0) => M.videoTracks(seq(p))[k];
  const A = (p, k = 0) => M.audioTracks(seq(p))[k];
  const spans = (t) => t.items.map((i) => [i.start, i.end, i.srcIn]);
  /** a(0-100) b(100-200) on V1+A1, linked pairs. */
  const twoClips = () => {
    let p = fresh();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 100, at: 0 })).project;
    p = run(p, C.place("overwrite", { mediaId: "b", srcIn: 50, length: 100, at: 100 })).project;
    return p;
  };
  const idAt = (t, f) => M.itemAt(t, f).id;

  // ---------- model ----------
  await test("new project has V1-V3 + A1-A3, V1/A1 targeted, sync lock on, valid", () => {
    const p = M.createProject();
    const s = seq(p);
    assert.deepEqual(M.videoTracks(s).map((t) => t.name), ["V1", "V2", "V3"]);
    assert.deepEqual(M.audioTracks(s).map((t) => t.name), ["A1", "A2", "A3"]);
    assert.deepEqual(s.tracks.filter((t) => t.targeted).map((t) => t.name).sort(), ["A1", "V1"]);
    assert.ok(s.tracks.every((t) => t.syncLock && !t.locked));
    M.assertValid(s);
    assert.deepEqual(JSON.parse(JSON.stringify(p)), p, "project is plain JSON");
  });

  await test("assertValid catches overlap and empty items", () => {
    const p = twoClips();
    const s = structuredClone(seq(p));
    M.videoTracks(s)[0].items[1].start = 90;
    assert.throws(() => M.assertValid(s), /overlap/);
    const s2 = structuredClone(seq(p));
    M.videoTracks(s2)[0].items[0].end = 0;
    assert.throws(() => M.assertValid(s2), /empty/);
  });

  await test("addTrack / removeTrack renumber and keep one of each kind", () => {
    let p = fresh();
    p = run(p, C.addTrack("video")).project;
    assert.equal(M.videoTracks(seq(p)).length, 4);
    p = run(p, C.removeTrack(V(p, 1).id)).project;
    assert.deepEqual(M.videoTracks(seq(p)).map((t) => [t.name, t.index]), [["V1", 0], ["V2", 1], ["V3", 2]]);
    let q = fresh();
    for (const t of M.audioTracks(seq(q)).slice(1)) q = run(q, C.removeTrack(t.id)).project;
    assert.throws(() => run(q, C.removeTrack(A(q).id)), /at least one audio/);
  });

  // ---------- insert / overwrite ----------
  await test("overwrite places linked video+audio on targeted tracks", () => {
    const p = twoClips();
    assert.deepEqual(spans(V(p)), [[0, 100, 0], [100, 200, 50]]);
    assert.deepEqual(spans(A(p)), [[0, 100, 0], [100, 200, 50]]);
    assert.equal(V(p).items[0].linkGroup, A(p).items[0].linkGroup);
    assert.ok(V(p).items[0].linkGroup);
  });

  await test("overwrite in the middle replaces content without changing duration", () => {
    let p = twoClips();
    p = run(p, C.place("overwrite", { mediaId: "short", srcIn: 0, length: 40, at: 80 })).project;
    assert.deepEqual(spans(V(p)), [[0, 80, 0], [80, 120, 0], [120, 200, 70]]);
    assert.equal(M.sequenceEnd(seq(p)), 200);
  });

  await test("insert splits at the point and pushes later content right on all sync-locked tracks", () => {
    let p = twoClips();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 50, at: 60, videoTrackId: V(p, 1).id, audio: false })).project;
    p = run(p, C.place("insert", { mediaId: "short", srcIn: 0, length: 30, at: 50 })).project;
    assert.deepEqual(spans(V(p)), [[0, 50, 0], [50, 80, 0], [80, 130, 50], [130, 230, 50]]);
    assert.deepEqual(spans(A(p)), [[0, 50, 0], [50, 80, 0], [80, 130, 50], [130, 230, 50]]);
    // V2 is sync-locked (not involved): its clip spanning 60-110 gets split? No: it starts at 60 > 50, so it just shifts.
    assert.deepEqual(spans(V(p, 1)), [[90, 140, 0]]);
  });

  await test("insert leaves a non-sync-locked track alone and never touches a locked one", () => {
    let p = twoClips();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 50, at: 60, videoTrackId: V(p, 1).id, audio: false })).project;
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 50, at: 60, videoTrackId: V(p, 2).id, audio: false })).project;
    p = run(p, C.setTrackFlag(V(p, 1).id, "syncLock", false)).project;
    p = run(p, C.setTrackFlag(V(p, 2).id, "locked", true)).project;
    p = run(p, C.place("insert", { mediaId: "short", srcIn: 0, length: 30, at: 50 })).project;
    assert.deepEqual(spans(V(p, 1)), [[60, 110, 0]]);
    assert.deepEqual(spans(V(p, 2)), [[60, 110, 0]]);
  });

  await test("place refuses a locked target and reports a missing media", () => {
    let p = twoClips();
    p = run(p, C.setTrackFlag(V(p).id, "targeted", true)).project;
    assert.throws(() => run(p, C.place("overwrite", { mediaId: "zzz", srcIn: 0, length: 10, at: 0 })), /isn't in the project/);
    p = run(p, C.setTrackFlag(V(p).id, "locked", true)).project;
    // locking un-targets V1, so video has nowhere to go; audio still lands on A1
    assert.equal(V(p).targeted, false);
    const r = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 10, at: 300 }));
    assert.equal(r.result.length, 1);
    assert.deepEqual(spans(V(r.project)), spans(V(p)));
  });

  // ---------- lift / extract / delete ----------
  await test("lift leaves a gap on targeted tracks", () => {
    const p = run(twoClips(), C.lift(80, 120)).project;
    assert.deepEqual(spans(V(p)), [[0, 80, 0], [120, 200, 70]]);
    assert.deepEqual(spans(A(p)), [[0, 80, 0], [120, 200, 70]]);
  });

  await test("extract closes the gap and deletes markers inside the range", () => {
    let p = twoClips();
    p = run(p, C.addMarker(90)).project;
    p = run(p, C.addMarker(150)).project;
    p = run(p, C.extract(80, 120)).project;
    assert.deepEqual(spans(V(p)), [[0, 80, 0], [80, 160, 70]]);
    assert.deepEqual(seq(p).markers.map((m) => m.f), [110]);
  });

  await test("extract is blocked by media on an uninvolved sync-locked track", () => {
    let p = twoClips();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 20, at: 90, videoTrackId: V(p, 1).id, audio: false })).project;
    assert.throws(() => run(p, C.extract(80, 120)), /sync-locked/);
    p = run(p, C.setTrackFlag(V(p, 1).id, "syncLock", false)).project;
    assert.deepEqual(spans(V(run(p, C.extract(80, 120)).project, 1)), [[90, 110, 0]]);
  });

  await test("clear removes linked partners and leaves a gap", () => {
    const p0 = twoClips();
    const p = run(p0, C.clearItems([idAt(V(p0), 10)])).project;
    assert.deepEqual(spans(V(p)), [[100, 200, 50]]);
    assert.deepEqual(spans(A(p)), [[100, 200, 50]]);
  });

  await test("clear with linked selection off removes only the clicked half", () => {
    let p = twoClips();
    p = run(p, C.setSequenceSetting("linkedSelection", false)).project;
    p = run(p, C.clearItems([idAt(V(p), 10)])).project;
    assert.equal(V(p).items.length, 1);
    assert.equal(A(p).items.length, 2);
  });

  await test("ripple delete closes the gap on every involved and sync-locked track", () => {
    const p0 = twoClips();
    const p = run(p0, C.rippleDelete([idAt(V(p0), 10)])).project;
    assert.deepEqual(spans(V(p)), [[0, 100, 50]]);
    assert.deepEqual(spans(A(p)), [[0, 100, 50]]);
  });

  await test("ripple delete gap", () => {
    let p = fresh();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 50, at: 0 })).project;
    p = run(p, C.place("overwrite", { mediaId: "b", srcIn: 0, length: 50, at: 80 })).project;
    p = run(p, C.rippleDeleteGap(V(p).id, 60)).project;
    assert.deepEqual(spans(V(p)), [[0, 50, 0], [50, 100, 0]]);
    assert.deepEqual(spans(A(p)), [[0, 50, 0], [50, 100, 0]]);
  });

  // ---------- razor ----------
  await test("razor cuts targeted tracks and their linked partners, keeping source continuity", () => {
    const r = run(twoClips(), C.razor(30));
    assert.equal(r.result, 2);
    assert.deepEqual(spans(V(r.project)), [[0, 30, 0], [30, 100, 30], [100, 200, 50]]);
    assert.deepEqual(spans(A(r.project)), [[0, 30, 0], [30, 100, 30], [100, 200, 50]]);
    const [l, rt] = [V(r.project).items[1], A(r.project).items[1]];
    assert.equal(l.linkGroup, rt.linkGroup, "right halves stay linked to each other");
    assert.notEqual(l.linkGroup, V(r.project).items[0].linkGroup, "and not to the left halves");
  });

  await test("razor 'all' cuts every unlocked track; locked tracks are skipped; cutting on an edit is a no-op", () => {
    let p = twoClips();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 100, at: 0, videoTrackId: V(p, 1).id, audio: false })).project;
    p = run(p, C.setTrackFlag(V(p, 1).id, "locked", true)).project;
    const r = run(p, C.razor(40, "all"));
    assert.equal(r.result, 2);
    assert.equal(V(r.project, 1).items.length, 1);
    assert.equal(run(p, C.razor(100, "all")).result, 0);
  });

  // ---------- move ----------
  await test("move overwrites where it lands and carries linked audio", () => {
    const p0 = twoClips();
    const p = run(p0, C.move([idAt(V(p0), 150)], -30)).project;
    assert.deepEqual(spans(V(p)), [[0, 70, 0], [70, 170, 50]]);
    assert.deepEqual(spans(A(p)), [[0, 70, 0], [70, 170, 50]]);
  });

  await test("move to another track; insert-move pushes content", () => {
    const p0 = twoClips();
    const up = run(p0, C.move([idAt(V(p0), 150)], 0, { videoTrackDelta: 1 })).project;
    assert.deepEqual(spans(V(up, 1)), [[100, 200, 50]]);
    assert.deepEqual(spans(V(up)), [[0, 100, 0]]);
    assert.throws(() => run(p0, C.move([idAt(V(p0), 150)], 0, { videoTrackDelta: 5 })), /no track/);
    const ins = run(p0, C.move([idAt(V(p0), 150)], -50, { mode: "insert" })).project;
    assert.deepEqual(spans(V(ins)), [[0, 50, 0], [50, 150, 50], [150, 200, 50]]);
  });

  await test("move can't go before frame 0; nudge moves by frames", () => {
    const p0 = twoClips();
    const p = run(p0, C.move([idAt(V(p0), 10)], -500)).project;
    assert.equal(V(p).items[0].start, 0);
    const nn = run(p0, C.nudge([idAt(V(p0), 150)], 5)).project;
    assert.deepEqual(spans(V(nn))[1], [105, 205, 50]);
  });

  // ---------- trims ----------
  await test("regular trim: head and tail, clamped by neighbours and media", () => {
    const p0 = twoClips();
    const b = idAt(V(p0), 150);
    let r = run(p0, C.trim(b, "start", 10));
    assert.equal(r.result, 10);
    assert.deepEqual(spans(V(r.project))[1], [110, 200, 60]);
    assert.deepEqual(spans(A(r.project))[1], [110, 200, 60], "linked audio trims too");
    r = run(p0, C.trim(b, "start", -30));
    assert.equal(r.result, 0, "can't overlap the previous clip");
    r = run(p0, C.trim(b, "end", 99999));
    assert.equal(r.result, 3000 - 150, "clamped to media length");
    r = run(p0, C.trim(b, "end", -500));
    assert.equal(V(r.project).items[1].end - V(r.project).items[1].start, 1, "keeps 1 frame minimum");
  });

  await test("Alt-trim (linked:false) trims only one half for a split edit", () => {
    const p0 = twoClips();
    const r = run(p0, C.trim(idAt(V(p0), 150), "start", 10, "regular", { linked: false }));
    assert.deepEqual(spans(V(r.project))[1], [110, 200, 60]);
    assert.deepEqual(spans(A(r.project))[1], [100, 200, 50]);
  });

  await test("ripple trim tail shortens and pulls later clips (all sync-locked tracks)", () => {
    let p = twoClips();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 30, at: 150, videoTrackId: V(p, 1).id, audio: false })).project;
    const a = idAt(V(p), 10);
    const r = run(p, C.trim(a, "end", -20, "ripple"));
    assert.equal(r.result, -20);
    assert.deepEqual(spans(V(r.project)), [[0, 80, 0], [80, 180, 50]]);
    assert.deepEqual(spans(A(r.project)), [[0, 80, 0], [80, 180, 50]]);
    assert.deepEqual(spans(V(r.project, 1)), [[130, 160, 0]]);
  });

  await test("ripple trim head keeps the clip's start and moves the rest left", () => {
    const p0 = twoClips();
    const r = run(p0, C.trim(idAt(V(p0), 150), "start", 20, "ripple"));
    assert.deepEqual(spans(V(r.project)), [[0, 100, 0], [100, 180, 70]]);
  });

  await test("ripple trim extending the tail pushes later clips right", () => {
    const p0 = twoClips();
    const r = run(p0, C.trim(idAt(V(p0), 10), "end", 25, "ripple"));
    assert.deepEqual(spans(V(r.project)), [[0, 125, 0], [125, 225, 50]]);
  });

  await test("roll moves the cut; total duration unchanged", () => {
    const p0 = twoClips();
    const r = run(p0, C.trim(idAt(V(p0), 10), "end", 15, "roll"));
    assert.equal(r.result, 15);
    assert.deepEqual(spans(V(r.project)), [[0, 115, 0], [115, 200, 65]]);
    assert.equal(M.sequenceEnd(seq(r.project)), 200);
    const back = run(p0, C.trim(idAt(V(p0), 10), "end", -200, "roll"));
    assert.equal(back.result, -50, "incoming clip can't roll past its media start (srcIn 50)");
  });

  // ---------- slip / slide / Q W E ----------
  await test("slip moves source only; clamped to media", () => {
    const p0 = twoClips();
    const r = run(p0, C.slip(idAt(V(p0), 150), -20));
    assert.deepEqual(spans(V(r.project))[1], [100, 200, 30]);
    assert.equal(run(p0, C.slip(idAt(V(p0), 150), -999)).result, -50);
  });

  await test("slide moves a clip between neighbours; neighbours compensate", () => {
    let p = fresh();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 100, at: 0 })).project;
    p = run(p, C.place("overwrite", { mediaId: "b", srcIn: 100, length: 50, at: 100 })).project;
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 200, length: 100, at: 150 })).project;
    const r = run(p, C.slide(idAt(V(p), 120), 10));
    assert.deepEqual(spans(V(r.project)), [[0, 110, 0], [110, 160, 100], [160, 250, 210]]);
    assert.equal(M.sequenceEnd(seq(r.project)), 250);
  });

  await test("Q / W ripple-trim to the playhead; E extends the nearest edge", () => {
    const p0 = twoClips();
    const q = run(p0, C.rippleTrimToPlayhead("prev", 130));
    assert.equal(q.result, 100);
    assert.deepEqual(spans(V(q.project)), [[0, 100, 0], [100, 170, 80]]);
    const w = run(p0, C.rippleTrimToPlayhead("next", 130));
    assert.deepEqual(spans(V(w.project)), [[0, 100, 0], [100, 130, 50]]);
    const e = run(p0, C.extendEditToPlayhead(idAt(V(p0), 150), 190));
    assert.deepEqual(spans(V(e.project))[1], [100, 190, 50]);
  });

  // ---------- markers, in/out, params ----------
  await test("markers ripple with an insert when ripple markers is on", () => {
    let p = twoClips();
    p = run(p, C.addMarker(150, { name: "beat", color: "amber" })).project;
    p = run(p, C.place("insert", { mediaId: "short", srcIn: 0, length: 10, at: 0 })).project;
    assert.equal(seq(p).markers[0].f, 160);
    p = run(p, C.setSequenceSetting("rippleMarkers", false)).project;
    p = run(p, C.place("insert", { mediaId: "short", srcIn: 0, length: 10, at: 0 })).project;
    assert.equal(seq(p).markers[0].f, 160);
  });

  await test("setInOut clears an inverted pair sensibly", () => {
    let p = run(fresh(), C.setInOut(10, 50)).project;
    assert.deepEqual([seq(p).inPoint, seq(p).outPoint], [10, 50]);
    p = run(p, C.setInOut(60)).project;
    assert.deepEqual([seq(p).inPoint, seq(p).outPoint], [60, undefined]);
    p = run(p, C.setInOut(null, null)).project;
    assert.deepEqual([seq(p).inPoint, seq(p).outPoint], [undefined, undefined]);
  });

  await test("keyframes: stopwatch, add, evaluate, travel with the clip, remove", () => {
    let p = twoClips();
    const b = idAt(V(p), 150);
    p = run(p, C.toggleAnimation(b, "opacity", 100)).project;
    p = run(p, C.setParam(b, "opacity", 0, 150)).project;
    let it = M.findItem(seq(p), b).item;
    assert.deepEqual(it.opacity.value.keyframes.map((k) => [k.f, k.v]), [[50, 100], [100, 0]], "source-anchored frames");
    assert.equal(K.evalParam(it.opacity.value, C.srcFrameOf(it, 125)), 50);
    p = run(p, C.move([b], 20)).project;
    it = M.findItem(seq(p), b).item;
    assert.equal(K.evalParam(it.opacity.value, C.srcFrameOf(it, 145)), 50, "keys follow a moved clip");
    p = run(p, C.removeKeyframe(b, "opacity", 120)).project;
    it = M.findItem(seq(p), b).item;
    assert.equal(it.opacity.value.keyframes.length, 1);
    p = run(p, C.toggleAnimation(b, "opacity", 120)).project;
    it = M.findItem(seq(p), b).item;
    assert.equal(it.opacity.value.keyframes, undefined);
  });

  await test("keyframe interpolation: linear, hold, ease", () => {
    const pr = { value: 0, keyframes: [{ f: 0, v: 0, interp: "linear" }, { f: 10, v: 100, interp: "linear" }] };
    assert.equal(K.evalParam(pr, 5), 50);
    assert.equal(K.evalParam(pr, -5), 0);
    assert.equal(K.evalParam(pr, 50), 100);
    assert.equal(K.evalParam({ ...pr, keyframes: [{ ...pr.keyframes[0], interp: "hold" }, pr.keyframes[1]] }, 9), 0);
    const ease = K.evalParam({ ...pr, keyframes: [{ ...pr.keyframes[0], interp: "ease" }, { ...pr.keyframes[1], interp: "ease" }] }, 2);
    assert.ok(ease < 20 && ease > 0, `ease starts slow (${ease})`);
  });

  await test("effects: add, toggle, reorder, set a param; audio-only clips refuse video effects", () => {
    let p = twoClips();
    const b = idAt(V(p), 150);
    let r = run(p, C.addEffect(b, "gaussian-blur")); p = r.project; const blur = r.result;
    r = run(p, C.addEffect(b, "lumetri-lite")); p = r.project; const lum = r.result;
    p = run(p, C.reorderEffect(b, lum, 0)).project;
    assert.deepEqual(M.findItem(seq(p), b).item.effects.map((e) => e.type), ["lumetri-lite", "gaussian-blur"]);
    p = run(p, C.setParam(b, `fx:${lum}:exposure`, 1.5, 150)).project;
    assert.equal(M.findItem(seq(p), b).item.effects[0].params.exposure.value, 1.5);
    p = run(p, C.toggleEffect(b, blur)).project;
    assert.equal(M.findItem(seq(p), b).item.effects[1].enabled, false);
    assert.throws(() => run(p, C.addEffect(idAt(A(p), 150), "bw")), /video clips/);
  });

  await test("transitions clamp to the clip length", () => {
    const p0 = twoClips();
    const p = run(p0, C.setTransition(idAt(V(p0), 10), "out", { type: "cross-dissolve", duration: 500 })).project;
    assert.equal(V(p).items[0].transitionOut.duration, 100);
  });

  await test("adjustment layer lands on a free upper track", () => {
    const r = run(twoClips(), C.addAdjustmentLayer(0, 60));
    const it = M.findItem(seq(r.project), r.result);
    assert.equal(it.track.name, "V2");
    assert.equal(it.item.kind, "adjustment");
  });

  await test("locked track: edits on its clips are refused", () => {
    let p = twoClips();
    const a = idAt(V(p), 10);
    p = run(p, C.setTrackFlag(V(p).id, "locked", true)).project;
    assert.throws(() => run(p, C.trim(a, "end", -5)), /locked/);
    assert.throws(() => run(p, C.setParam(a, "opacity", 10, 5)), /locked/);
  });

  // ---------- undo / redo ----------
  await test("apply never mutates the input; inverse restores the original exactly", () => {
    const p0 = twoClips();
    const snap = structuredClone(p0);
    const r = run(p0, C.razor(30));
    assert.deepEqual(p0, snap);
    const back = C.apply(r.project, r.inverse).project;
    assert.deepEqual(back, snap);
  });

  await test("history: exec / undo / redo, redo cleared by a new edit, capped", () => {
    let st = { project: twoClips(), history: C.emptyHistory() };
    const orig = structuredClone(st.project);
    st = C.exec(st, C.razor(30));
    st = C.exec(st, C.lift(0, 30));
    assert.equal(V(st.project).items.length, 2);
    let u = C.undo(st); assert.equal(u.label, "lift");
    u = C.undo(u); assert.deepEqual(u.project, orig);
    assert.equal(C.undo(u), null);
    const r = C.redo(u); assert.equal(V(r.project).items.length, 3);
    const branched = C.exec(r, C.addMarker(5));
    assert.equal(branched.history.future.length, 0);
    let big = { project: M.createProject(), history: C.emptyHistory() };
    for (let k = 0; k < C.HISTORY_CAP + 5; k++) big = C.exec(big, C.addMarker(k));
    assert.equal(big.history.past.length, C.HISTORY_CAP);
  });

  await test("a failed edit throws EditError and leaves state untouched", () => {
    const st = { project: twoClips(), history: C.emptyHistory() };
    const snap = structuredClone(st.project);
    assert.throws(() => C.exec(st, C.extract(5, 5)), C.EditError);
    assert.deepEqual(st.project, snap);
  });

  await test("copy / paste overwrite and paste insert keep links and land on the same tracks", () => {
    let p = twoClips();
    const clip = C.copyItems(seq(p), [idAt(V(p), 10)]);
    assert.equal(clip.length, 2, "linked audio copied too");
    let r = run(p, C.pasteItems(clip, 150));
    assert.deepEqual(spans(V(r.project)), [[0, 100, 0], [100, 150, 50], [150, 250, 0]]);
    const [nv, na] = r.result.map((id) => M.findItem(seq(r.project), id).item);
    assert.equal(nv.linkGroup, na.linkGroup);
    assert.notEqual(nv.linkGroup, V(p).items[0].linkGroup);
    r = run(p, C.pasteItems(clip, 100, "insert"));
    assert.deepEqual(spans(V(r.project)), [[0, 100, 0], [100, 200, 0], [200, 300, 50]]);
    assert.deepEqual(spans(A(r.project)), [[0, 100, 0], [100, 200, 0], [200, 300, 50]]);
  });

  // ---------- render plan (shared by preview and export) ----------
  const RP = await imp("render-plan");
  await test("render plan: track order, disabled clips, mute/solo, centred dissolve uses handles", () => {
    let p = twoClips();
    p = run(p, C.place("overwrite", { mediaId: "a", srcIn: 0, length: 20, at: 0, videoTrackId: V(p, 1).id, audio: false })).project;
    const b = idAt(V(p), 150);
    p = run(p, C.setTransition(b, "in", { type: "cross-dissolve", duration: 30, align: "center" })).project;
    const vl = RP.videoLayers(p, seq(p));
    assert.deepEqual(vl.map((l) => l.track.name), ["V1", "V1", "V2"]);
    const [la, lb] = vl;
    assert.deepEqual([la.from, la.to], [0, 115], "outgoing held 15 frames past the cut");
    assert.deepEqual([lb.from, lb.to, lb.srcAt], [85, 200, 35], "incoming starts 15 early from its handle");
    assert.equal(RP.fadeAt(lb, 85), 0); assert.equal(RP.fadeAt(lb, 100), 0.5); assert.equal(RP.fadeAt(lb, 115), 1);
    const al = RP.audioLayers(p, seq(p));
    assert.equal(al.length, 2);
    p = run(p, C.setTrackFlag(A(p).id, "muted", true)).project;
    assert.equal(RP.audioLayers(p, seq(p)).length, 0);
    p = run(p, C.setTrackFlag(A(p).id, "muted", false)).project;
    p = run(p, C.setTrackFlag(A(p, 1).id, "solo", true)).project;
    assert.equal(RP.audioLayers(p, seq(p)).length, 0, "solo on an empty track silences the rest");
    p = run(p, C.setEnabled([idAt(V(p), 10)], false)).project;
    assert.equal(RP.videoLayers(p, seq(p)).filter((l) => l.track.name === "V1").length, 1);
  });

  await test("export graph: one input per layer, overlays bottom-up, sendcmd for animated opacity, presets", async () => {
    const G = await imp("render-graph");
    let p = twoClips();
    const b = idAt(V(p), 150);
    p = run(p, C.toggleAnimation(b, "opacity", 100)).project;
    p = run(p, C.setParam(b, "opacity", 0, 199)).project;
    p = run(p, C.setInOut(50, 149)).project;
    const plan = G.buildExport(p, { preset: "h264-1080", useInOut: true, output: "out.mp4" });
    assert.equal(plan.frames, 100);
    assert.equal(plan.args.filter((x) => x === "-i").length, 4, "2 video + 2 audio inputs");
    assert.ok(plan.graph.includes("[b0][l0]overlay") && plan.graph.includes("[b1][l1]overlay"));
    assert.ok(plan.graph.includes("sendcmd=f=cmds1.txt"));
    assert.deepEqual(Object.keys(plan.cmds), ["cmds1.txt"]);
    assert.ok(plan.graph.includes("amix=inputs=2"));
    assert.equal(plan.args[plan.args.length - 1], "out.mp4");
    const ss = plan.args.map((x, k) => (x === "-ss" ? Number(plan.args[k + 1]) : null)).filter((x) => x !== null);
    assert.ok(ss.slice(0, 2).every((x) => Math.abs(x - 50 / 30) < 1e-5), "first layer seeks to source frame 50");
    const wav = G.buildExport(p, { preset: "wav", output: "o.wav" });
    assert.ok(!wav.graph.includes("[vout]") && wav.args.includes("pcm_s16le"));
  });

  // ---------- snapping ----------
  await test("snapping: candidates, nearest within threshold, range snap picks the closer edge", () => {
    let p = twoClips();
    p = run(p, C.addMarker(150)).project;
    p = run(p, C.setInOut(20, 39)).project;
    const pts = S.snapPoints({ ...seq(p), playhead: 77 });
    assert.deepEqual(pts, [0, 20, 40, 77, 100, 150, 200]);
    assert.deepEqual(S.snap(97, pts, 4), { f: 100, snapped: true });
    assert.deepEqual(S.snap(90, pts, 4), { f: 90, snapped: false });
    const ex = S.snapPoints(seq(p), new Set([idAt(V(p), 150), idAt(A(p), 150)]), 0);
    assert.ok(!ex.includes(200), "excluded clip's edges aren't candidates");
    assert.deepEqual(S.snapRange(148, 198, pts, 5), { delta: 2, at: 150 });
  });

  // ---------- timecode ----------
  await test("timecode NDF/DF round trips at 23.976/24/25/29.97/30/59.94", () => {
    const R = M.RATE_PRESETS;
    assert.equal(T.framesToTC(0, R["30"]), "00:00:00:00");
    assert.equal(T.framesToTC(30 * 3661 + 7, R["30"]), "01:01:01:07");
    assert.equal(T.framesToTC(1800, R["29.97"]), "00:01:00;02");
    assert.equal(T.framesToTC(17982, R["29.97"]), "00:10:00;00");
    assert.equal(T.framesToTC(3600, R["59.94"]), "00:01:00;04");
    for (const key of ["23.976", "24", "25", "29.97", "30", "59.94"]) {
      for (const f of [0, 1, 1799, 1800, 1801, 17982, 107892, 123456]) {
        assert.equal(T.tcToFrames(T.framesToTC(f, R[key]), R[key]), f, `${key} @ ${f}`);
      }
    }
    assert.equal(T.tcToFrames("1:00", R["30"]), 30);
    assert.equal(T.tcToFrames("250", R["30"]), 250);
    assert.equal(T.tcToFrames("00:00:00:40", R["30"]), null);
  });

  // ---------- three-point ----------
  await test("three-point: all four inference cases plus conflicts", () => {
    assert.deepEqual(P.resolveThreePoint({ srcIn: 10, srcOut: 19, playhead: 50, clipLen: 100 }), { ok: true, srcIn: 10, srcEnd: 20, seqIn: 50, length: 10 });
    assert.deepEqual(P.resolveThreePoint({ srcIn: 10, seqIn: 5, seqOut: 14, playhead: 0, clipLen: 100 }), { ok: true, srcIn: 10, srcEnd: 20, seqIn: 5, length: 10 });
    assert.deepEqual(P.resolveThreePoint({ srcOut: 29, seqIn: 5, seqOut: 14, playhead: 0, clipLen: 100 }), { ok: true, srcIn: 20, srcEnd: 30, seqIn: 5, length: 10 });
    assert.deepEqual(P.resolveThreePoint({ srcIn: 10, srcOut: 19, seqOut: 99, playhead: 0, clipLen: 100 }), { ok: true, srcIn: 10, srcEnd: 20, seqIn: 90, length: 10 });
    assert.equal(P.resolveThreePoint({ srcIn: 0, srcOut: 9, seqIn: 0, seqOut: 19, playhead: 0, clipLen: 100 }).ok, false);
    assert.equal(P.resolveThreePoint({ srcIn: 0, srcOut: 9, seqOut: 3, playhead: 0, clipLen: 100 }).ok, false);
    assert.equal(P.resolveThreePoint({ srcIn: 50, srcOut: 200, playhead: 0, clipLen: 100 }).ok, false);
  });

  console.log(`\n${n} tests passed`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
