/**
 * The Learning Station's 3D model format ("darkhorse.model/1").
 *
 * One JSON document describes a model the viewer can take apart: a tree of parts
 * (procedural shapes or pieces of a GLB file), what each part is for, how it moves
 * over one "cycle", and an ordered walkthrough of camera moves, highlights and
 * narration. Celeste writes these from chat for any topic, so the parser here is
 * forgiving: it keeps what it can use, drops what it can't, and says what it dropped.
 *
 * Pure TypeScript (its only import, finish.ts, is pure too), so the server, the
 * browser and the Node tests all share it.
 */

import { isFinishKind } from "./finish";

export const FORMAT = "darkhorse.model/1";

export type Vec3 = [number, number, number];

/**
 * Shapes the viewer can build without any file. Sizes are in scene units.
 * Edges are rounded or chamfered automatically (the way machined and cast parts
 * are), so highlights roll over them instead of stopping at a knife edge.
 */
export type Geometry =
  /** `radius` rounds the edges; left out, it gets a small machined round. */
  | { type: "box"; size: Vec3; radius?: number }
  | { type: "cylinder"; radius: number; radiusTop?: number; height: number; segments?: number }
  | { type: "tube"; outer: number; inner: number; height: number; segments?: number }
  | { type: "sphere"; radius: number }
  | { type: "cone"; radius: number; height: number }
  | { type: "torus"; radius: number; tube: number; arc?: number }
  | { type: "capsule"; radius: number; length: number }
  /** Involute-style teeth with chamfered faces. `spokes` cuts that many windows between hub and rim (watch "crossings"). */
  | { type: "gear"; teeth: number; radius: number; thickness: number; toothDepth?: number; bore?: number; spokes?: number }
  /** A hex-head bolt along y: head on top (from y = 0 up), threaded shank below (down to y = -length). `head: 0` gives a threaded stud. */
  | { type: "bolt"; radius: number; length: number; head?: number; thread?: boolean }
  /** A hex nut or hex body along y, centred, with an optional round bore. */
  | { type: "hex"; radius: number; height: number; bore?: number }
  /** A coil spring along y: valve springs, mainsprings drawn as coils. */
  | { type: "helix"; radius: number; pitch: number; turns: number; wire: number }
  /** A flat spiral in the x-y plane: hairsprings, mainsprings. */
  | { type: "spiral"; inner: number; outer: number; turns: number; wire: number }
  /**
   * A turned part: the profile [[r, y], ...] (r >= 0, the distance from the axis) spun about y.
   * Pistons, valves, nozzles, bottles, bones, shafts with shoulders. `round` softens the profile's corners.
   */
  | { type: "lathe"; profile: [number, number][]; segments?: number; round?: number; arc?: number }
  /**
   * A cut-out plate: the outline [[x, y], ...] in the x-y plane, pushed `depth` along z (centred), with
   * optional `holes` and rounded `round` corners and a `bevel` on the faces. Brackets, connecting rods,
   * housings, circuit boards, wings, leaves, logos.
   */
  | { type: "extrude"; shape: [number, number][]; depth: number; holes?: [number, number][][]; round?: number; bevel?: number }
  /**
   * A smooth tube along a curve through `points` (parent space): hoses, cables, wires, blood vessels,
   * nerves, exhaust and fuel lines. `radiusEnd` tapers it; `closed` makes a loop; `inner` makes it hollow
   * (a port or pipe you can see into when it's cut open).
   */
  | { type: "sweep"; points: Vec3[]; radius: number; radiusEnd?: number; closed?: boolean; inner?: number }
  | { type: "glb"; src: string; node?: string };

/**
 * How a part moves over one cycle (t from 0 to 1). Offsets add on top of the part's
 * own position and rotation, so moving parts can sit inside moving assemblies.
 * Phases are fractions of a turn or of the cycle.
 */
export type Anim =
  | { type: "rotate"; axis: Vec3; turns: number; phase?: number }
  /** Stepped rotation, like an escape wheel: `steps` jumps per cycle that add up to `turns`. */
  | { type: "tick"; axis: Vec3; turns: number; steps: number; phase?: number }
  /** Back-and-forth rotation (degrees either side), `count` times per cycle. */
  | { type: "oscillate"; axis: Vec3; amplitude: number; count: number; phase?: number }
  /** Back-and-forth slide along an axis, `count` times per cycle. */
  | { type: "slide"; axis: Vec3; amplitude: number; count: number; phase?: number }
  /** A piston on a crank (crank radius r, rod length l): exact slider-crank motion along the axis. */
  | { type: "piston"; axis: Vec3; r: number; l: number; turns: number; phase?: number }
  /** The connecting rod of that piston: follows the pin and swings about `pivot`. */
  | { type: "rod"; axis: Vec3; pivot: Vec3; r: number; l: number; turns: number; phase?: number }
  /** Moves `lift` along the axis inside each window (cam-driven valves, plungers). */
  | { type: "lift"; axis: Vec3; lift: number; windows: [number, number][] }
  /** Lights up inside each window (combustion, a signal passing through). `fade` also fades it in and out. */
  | { type: "glow"; windows: [number, number][]; color?: string; fade?: boolean };

export type Part = {
  id: string;
  name: string;
  /** The part this one belongs to; its position, rotation and motion are relative to that parent. */
  parent?: string;
  /** Where it sits in the system → assembly → part → sub-part ladder. */
  kind?: "system" | "assembly" | "part" | "subpart";
  /** Leave out for a pure group (an assembly made only of its children). */
  geometry?: Geometry;
  position?: Vec3;
  /** Degrees about x, y, z. */
  rotation?: Vec3;
  scale?: Vec3;
  color?: string;
  /** 0..1 */
  metal?: number;
  rough?: number;
  opacity?: number;
  /** Repeat the shape `count` times, each copy moved by `offset` (fins, cores, teeth rows). */
  repeat?: { count: number; offset: Vec3; count2?: number; offset2?: Vec3 };
  /** What it does, in plain words. */
  function?: string;
  /** What it is made of. */
  material?: string;
  /** Surface finish for the Studio look (see FINISH_KINDS in finish.ts). Worked out from `material` when left out. */
  finish?: string;
  /** How it connects to the rest: part ids or short phrases. */
  connects?: string[];
  description?: string;
  /** Short facts: "Bore": "86 mm". */
  specs?: Record<string, string>;
  /** Where it goes in the exploded view (scene units, parent space). Automatic when left out. */
  explode?: Vec3;
  anim?: Anim[];
  /** Id of a deeper model of this part (drill down). */
  detail?: string;
  /** For a GLB part: show each named node of the file as its own sub-part. */
  expand?: boolean;
};

export type Section = { axis: "x" | "y" | "z"; offset: number; flip?: boolean };

export type Step = {
  title: string;
  /** One or two spoken sentences: Celeste reads this aloud. */
  say: string;
  /** Parts the camera frames. */
  focus?: string[];
  /** Parts lit up for this step. */
  highlight?: string[];
  /** Only these parts (and their children) are shown. */
  isolate?: string[];
  hide?: string[];
  /** 0..1 exploded-view amount. */
  explode?: number;
  section?: Section | null;
  xray?: boolean;
  /** Cycle time to hold at, or a [from, to] range played over the step. */
  time?: number | [number, number];
  /** Keep the cycle running during the step. */
  loop?: boolean;
  /** Seconds; worked out from the narration when left out. */
  duration?: number;
  camera?: { position: Vec3; target: Vec3 };
  /** A big on-screen number for the step ("720" "°", "two crank turns per cycle"). */
  stat?: { value: string; unit?: string; label?: string };
};

export type Scene = {
  format: typeof FORMAT;
  id: string;
  title: string;
  summary?: string;
  /** For the breadcrumbs: the model this one is a closer look at. */
  parentModel?: string;
  units?: string;
  camera?: { position: Vec3; target: Vec3 };
  /** One full cycle of the motion: how long it takes and what the scrubber shows. */
  cycle?: { seconds: number; label?: string; scale?: number };
  parts: Part[];
  steps: Step[];
  sources?: string[];
};

export type ParseResult = { scene: Scene | null; warnings: string[]; error?: string };

// ---- Helpers ---------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, lo = -1e6, hi = 1e6): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : undefined;
const str = (v: unknown, max = 600): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const vec = (v: unknown): Vec3 | undefined => {
  if (!Array.isArray(v) || v.length < 3) return undefined;
  const a = v.slice(0, 3).map((x) => num(x));
  return a.every((x) => x !== undefined) ? (a as Vec3) : undefined;
};
const axis = (v: unknown): Vec3 | undefined => {
  if (v === "x") return [1, 0, 0];
  if (v === "y") return [0, 1, 0];
  if (v === "z") return [0, 0, 1];
  const a = vec(v);
  if (!a) return undefined;
  const len = Math.hypot(...a);
  return len > 1e-9 ? [a[0] / len, a[1] / len, a[2] / len] : undefined;
};
const windows = (v: unknown): [number, number][] | undefined => {
  const raw = Array.isArray(v) && v.length === 2 && typeof v[0] === "number" ? [v] : v;
  if (!Array.isArray(raw)) return undefined;
  const out = raw
    .filter((w): w is unknown[] => Array.isArray(w) && w.length >= 2)
    .map((w) => [num(w[0], -1, 2), num(w[1], -1, 2)] as const)
    .filter((w): w is readonly [number, number] => w[0] !== undefined && w[1] !== undefined && w[1] > w[0])
    .map((w) => [w[0], w[1]] as [number, number]);
  return out.length ? out.slice(0, 32) : undefined;
};
const color = (v: unknown): string | undefined => {
  const s = str(v, 32);
  if (!s) return undefined;
  if (/^#?[0-9a-f]{6}$/i.test(s)) return s.startsWith("#") ? s : `#${s}`;
  if (/^#?[0-9a-f]{3}$/i.test(s)) { const h = s.replace("#", ""); return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`; }
  return /^[a-z]{3,20}$/i.test(s) ? s.toLowerCase() : undefined;
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** A safe model id: lowercase letters, digits and dashes. */
export function modelId(raw: unknown): string | null {
  const s = typeof raw === "string" ? slug(raw) : "";
  return s.length >= 2 ? s : null;
}

/** Only files the Console serves itself, or http(s) links. */
export function safeSrc(raw: unknown): string | undefined {
  const s = str(raw, 500);
  if (!s) return undefined;
  if (/^[\w.-]+\.(glb|gltf)$/i.test(s)) return s; // a file in the models folder
  if (/^\/api\/learn\/model\/file\/[\w.-]+\.(glb|gltf)(\?.*)?$/i.test(s)) return s;
  if (/^https:\/\/[^\s"'<>]+$/i.test(s)) return s;
  return undefined;
}

/** A list of [a, b] number pairs (profiles and outlines), at most `max` long; consecutive repeats dropped. */
const pts2 = (v: unknown, max: number): [number, number][] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const out: [number, number][] = [];
  for (const p of v.slice(0, max)) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const a = num(p[0]), b = num(p[1]);
    if (a === undefined || b === undefined) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - a) < 1e-9 && Math.abs(last[1] - b) < 1e-9) continue;
    out.push([a, b]);
  }
  return out.length ? out : undefined;
};

function geometry(g: unknown, w: string[], where: string): Geometry | undefined {
  if (!isObj(g)) return undefined;
  const t = String(g.type ?? "").toLowerCase();
  const pos = (v: unknown, d?: number) => num(v, 1e-4, 1e4) ?? d;
  switch (t) {
    case "box": {
      const size = vec(g.size) ?? (num(g.width) !== undefined ? [num(g.width)!, num(g.height) ?? 1, num(g.depth) ?? 1] as Vec3 : undefined);
      if (!size) break;
      return { type: "box", size: size.map((x) => Math.max(1e-4, Math.abs(x))) as Vec3, ...(pos(g.radius) ? { radius: pos(g.radius) } : {}) };
    }
    case "cylinder": case "disc": case "disk": {
      const radius = pos(g.radius), height = pos(g.height ?? g.length ?? g.thickness);
      if (!radius || !height) break;
      return { type: "cylinder", radius, height, ...(num(g.radiusTop, 0, 1e4) !== undefined ? { radiusTop: num(g.radiusTop, 0, 1e4) } : {}), ...(num(g.segments, 3, 96) ? { segments: Math.round(num(g.segments, 3, 96)!) } : {}) };
    }
    case "tube": case "ring": case "pipe": {
      const outer = pos(g.outer ?? g.radius), inner = num(g.inner, 0, 1e4), height = pos(g.height ?? g.length ?? g.thickness);
      if (!outer || inner === undefined || !height || inner >= outer) break;
      return { type: "tube", outer, inner, height, ...(num(g.segments, 3, 96) ? { segments: Math.round(num(g.segments, 3, 96)!) } : {}) };
    }
    case "sphere": case "ball": {
      const radius = pos(g.radius);
      if (!radius) break;
      return { type: "sphere", radius };
    }
    case "cone": {
      const radius = pos(g.radius), height = pos(g.height);
      if (!radius || !height) break;
      return { type: "cone", radius, height };
    }
    case "torus": {
      const radius = pos(g.radius), tube = pos(g.tube);
      if (!radius || !tube) break;
      const arc = num(g.arc, 1, 360);
      return { type: "torus", radius, tube, ...(arc ? { arc } : {}) };
    }
    case "capsule": {
      const radius = pos(g.radius), length = pos(g.length ?? g.height);
      if (!radius || !length) break;
      return { type: "capsule", radius, length };
    }
    case "gear": {
      const teeth = Math.round(num(g.teeth, 3, 400) ?? 0), radius = pos(g.radius), thickness = pos(g.thickness ?? g.height, 0.1);
      if (teeth < 3 || !radius) break;
      const bore = num(g.bore, 0, radius * 0.9);
      const toothDepth = num(g.toothDepth, 0, radius * 0.5);
      const spokes = Math.round(num(g.spokes, 0, 12) ?? 0);
      return { type: "gear", teeth, radius, thickness: thickness!, ...(toothDepth !== undefined ? { toothDepth } : {}), ...(bore ? { bore } : {}), ...(spokes >= 2 ? { spokes } : {}) };
    }
    case "bolt": case "screw": case "stud": {
      const radius = pos(g.radius), length = pos(g.length ?? g.height);
      if (!radius || !length) break;
      const head = num(g.head, 0, length * 4);
      return { type: "bolt", radius, length, ...(head !== undefined ? { head } : t === "stud" ? { head: 0 } : {}), ...(g.thread === false ? { thread: false } : {}) };
    }
    case "hex": case "nut": {
      const radius = pos(g.radius), height = pos(g.height ?? g.thickness);
      if (!radius || !height) break;
      const bore = num(g.bore, 0, radius * 0.85);
      return { type: "hex", radius, height, ...(bore ? { bore } : {}) };
    }
    case "helix": case "spring": case "coil": {
      const radius = pos(g.radius), pitch = pos(g.pitch), turns = num(g.turns, 0.25, 200), wire = pos(g.wire, 0.05);
      if (!radius || !pitch || !turns) break;
      return { type: "helix", radius, pitch, turns, wire: wire! };
    }
    case "spiral": {
      const inner = num(g.inner, 0, 1e4), outer = pos(g.outer), turns = num(g.turns, 0.25, 200), wire = pos(g.wire, 0.05);
      if (inner === undefined || !outer || !turns || inner >= outer) break;
      return { type: "spiral", inner, outer, turns, wire: wire! };
    }
    case "lathe": case "revolve": case "turned": {
      const prof = pts2(g.profile ?? g.points, 200)?.map(([r, y]) => [Math.abs(r), y] as [number, number]);
      if (!prof || prof.length < 2) { w.push(`${where}: a lathe needs a profile of at least two [r, y] points`); return undefined; }
      const segments = num(g.segments, 6, 128), round = num(g.round, 0, 1e3), arc = num(g.arc, 1, 360);
      return { type: "lathe", profile: prof, ...(segments ? { segments: Math.round(segments) } : {}), ...(round ? { round } : {}), ...(arc && arc < 360 ? { arc } : {}) };
    }
    case "extrude": case "plate": case "profile": case "outline": {
      const shape = pts2(g.shape ?? g.points ?? g.outline, 400), depth = pos(g.depth ?? g.thickness ?? g.height);
      if (!shape || shape.length < 3 || !depth) { w.push(`${where}: an extrude needs a shape of at least three [x, y] points and a depth`); return undefined; }
      const holes = (Array.isArray(g.holes) ? g.holes : []).slice(0, 48).map((h) => pts2(h, 200)).filter((h): h is [number, number][] => !!h && h.length >= 3);
      const round = num(g.round, 0, 1e3), bevel = num(g.bevel, 0, depth * 0.45);
      return { type: "extrude", shape, depth, ...(holes.length ? { holes } : {}), ...(round ? { round } : {}), ...(bevel !== undefined ? { bevel } : {}) };
    }
    case "sweep": case "hose": case "cable": case "wire": case "path": case "vessel": {
      const points = (Array.isArray(g.points) ? g.points : []).slice(0, 200).map(vec).filter((v): v is Vec3 => !!v);
      const radius = pos(g.radius ?? g.wire ?? g.thickness);
      if (points.length < 2 || !radius) { w.push(`${where}: a sweep needs two or more [x, y, z] points and a radius`); return undefined; }
      const radiusEnd = num(g.radiusEnd, 1e-4, 1e4);
      const inner = num(g.inner, 1e-4, Math.min(radius, radiusEnd ?? radius) * 0.97);
      return { type: "sweep", points, radius, ...(radiusEnd !== undefined ? { radiusEnd } : {}), ...(g.closed === true && points.length >= 3 ? { closed: true } : {}), ...(inner !== undefined ? { inner } : {}) };
    }
    case "glb": case "gltf": case "file": {
      const src = safeSrc(g.src ?? g.url ?? g.file);
      if (!src) { w.push(`${where}: GLB source must be a file in the models folder or an https link`); return undefined; }
      return { type: "glb", src, ...(str(g.node, 120) ? { node: str(g.node, 120) } : {}) };
    }
  }
  w.push(`${where}: dropped a shape it couldn't build (${t || "no type"})`);
  return undefined;
}

function anims(raw: unknown, w: string[], where: string): Anim[] | undefined {
  const list = Array.isArray(raw) ? raw : isObj(raw) ? [raw] : [];
  const out: Anim[] = [];
  for (const a of list.slice(0, 8)) {
    if (!isObj(a)) continue;
    const t = String(a.type ?? "").toLowerCase();
    const ax = axis(a.axis) ?? [0, 0, 1];
    const phase = num(a.phase, -100, 100);
    const ph = phase !== undefined ? { phase } : {};
    if (t === "rotate" || t === "spin") {
      const turns = num(a.turns, -1e5, 1e5);
      if (turns !== undefined) { out.push({ type: "rotate", axis: ax, turns, ...ph }); continue; }
    } else if (t === "tick") {
      const turns = num(a.turns, -1e5, 1e5), steps = Math.round(num(a.steps, 1, 1e5) ?? 0);
      if (turns !== undefined && steps >= 1) { out.push({ type: "tick", axis: ax, turns, steps, ...ph }); continue; }
    } else if (t === "oscillate" || t === "swing") {
      const amplitude = num(a.amplitude, -720, 720), count = num(a.count, 0, 1e5) ?? 1;
      if (amplitude !== undefined) { out.push({ type: "oscillate", axis: ax, amplitude, count, ...ph }); continue; }
    } else if (t === "slide") {
      const amplitude = num(a.amplitude, -1e4, 1e4), count = num(a.count, 0, 1e5) ?? 1;
      if (amplitude !== undefined) { out.push({ type: "slide", axis: ax, amplitude, count, ...ph }); continue; }
    } else if (t === "piston" || t === "rod") {
      const r = num(a.r, 1e-4, 1e4), l = num(a.l, 1e-4, 1e4), turns = num(a.turns, -1e5, 1e5) ?? 1;
      if (r && l && l > r) {
        if (t === "piston") out.push({ type: "piston", axis: axis(a.axis) ?? [0, 1, 0], r, l, turns, ...ph });
        else out.push({ type: "rod", axis: axis(a.axis) ?? [0, 1, 0], pivot: axis(a.pivot) ?? [0, 0, 1], r, l, turns, ...ph });
        continue;
      }
    } else if (t === "lift" || t === "cam") {
      const lift = num(a.lift, -1e4, 1e4), win = windows(a.windows ?? a.window);
      if (lift !== undefined && win) { out.push({ type: "lift", axis: axis(a.axis) ?? [0, -1, 0], lift, windows: win }); continue; }
    } else if (t === "glow" || t === "pulse") {
      const win = windows(a.windows ?? a.window);
      if (win) { out.push({ type: "glow", windows: win, ...(color(a.color) ? { color: color(a.color) } : {}), ...(a.fade === true ? { fade: true } : {}) }); continue; }
    }
    w.push(`${where}: dropped a motion it couldn't use (${t || "no type"})`);
  }
  return out.length ? out : undefined;
}

const KINDS = new Set(["system", "assembly", "part", "subpart"]);

function idList(v: unknown, ids: Set<string>): string[] | undefined {
  const list = (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).map((x) => (typeof x === "string" ? x.trim() : "")).filter((x) => ids.has(x));
  return list.length ? [...new Set(list)] : undefined;
}

function step(raw: unknown, ids: Set<string>, i: number): Step | null {
  if (!isObj(raw)) return null;
  const say = str(raw.say ?? raw.narration ?? raw.text, 600);
  const title = str(raw.title, 120) ?? `Step ${i + 1}`;
  if (!say) return null;
  const s: Step = { title, say };
  const focus = idList(raw.focus, ids), highlight = idList(raw.highlight, ids), isolate = idList(raw.isolate, ids), hide = idList(raw.hide, ids);
  if (focus) s.focus = focus;
  if (highlight) s.highlight = highlight;
  if (isolate) s.isolate = isolate;
  if (hide) s.hide = hide;
  const ex = num(raw.explode, 0, 1);
  if (ex !== undefined) s.explode = ex;
  if (raw.section === null || raw.section === false) s.section = null;
  else if (isObj(raw.section) && ["x", "y", "z"].includes(String(raw.section.axis))) {
    s.section = { axis: raw.section.axis as "x" | "y" | "z", offset: num(raw.section.offset) ?? 0, ...(raw.section.flip === true ? { flip: true } : {}) };
  }
  if (typeof raw.xray === "boolean") s.xray = raw.xray;
  if (Array.isArray(raw.time)) {
    const a = num(raw.time[0], 0, 1), b = num(raw.time[1], 0, 1);
    if (a !== undefined && b !== undefined) s.time = [a, b];
  } else if (num(raw.time, 0, 1) !== undefined) s.time = num(raw.time, 0, 1);
  if (raw.loop === true) s.loop = true;
  const d = num(raw.duration, 1, 120);
  if (d) s.duration = d;
  if (isObj(raw.camera)) {
    const p = vec(raw.camera.position), t = vec(raw.camera.target);
    if (p && t) s.camera = { position: p, target: t };
  }
  if (isObj(raw.stat)) {
    const value = typeof raw.stat.value === "number" ? String(raw.stat.value) : str(raw.stat.value, 16);
    if (value) s.stat = { value, ...(str(raw.stat.unit, 12) ? { unit: str(raw.stat.unit, 12) } : {}), ...(str(raw.stat.label, 80) ? { label: str(raw.stat.label, 80) } : {}) };
  }
  return s;
}

/**
 * Turn whatever JSON came in (from Celeste, a file, or a built-in) into a scene the
 * viewer can trust. Never throws.
 */
export function parseScene(input: unknown): ParseResult {
  const w: string[] = [];
  let raw = input;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch (e) { return { scene: null, warnings: w, error: `Not valid JSON: ${(e as Error).message}` }; }
  }
  if (!isObj(raw)) return { scene: null, warnings: w, error: "A model must be a JSON object." };
  const title = str(raw.title, 120) ?? "Untitled model";
  const id = modelId(raw.id) ?? modelId(title) ?? "model";
  const rawParts = Array.isArray(raw.parts) ? raw.parts.slice(0, 1500) : [];
  if (rawParts.length > 0 && Array.isArray(raw.parts) && raw.parts.length > 1500) w.push("Kept the first 1500 parts.");

  // First pass: ids (unique, safe).
  const seen = new Set<string>();
  const parts: Part[] = [];
  const pending: { p: Record<string, unknown>; part: Part }[] = [];
  rawParts.forEach((p: unknown, i: number) => {
    if (!isObj(p)) return;
    let pid = str(p.id, 80)?.replace(/[^\w./:-]/g, "-") ?? `part-${i + 1}`;
    if (seen.has(pid)) { let n = 2; while (seen.has(`${pid}-${n}`)) n++; w.push(`Part id "${pid}" was used twice; renamed one.`); pid = `${pid}-${n}`; }
    seen.add(pid);
    const part: Part = { id: pid, name: str(p.name, 120) ?? pid };
    pending.push({ p, part });
    parts.push(part);
  });
  if (!parts.length) return { scene: null, warnings: w, error: "The model has no parts." };

  // Second pass: everything else (needs the full id list).
  for (const { p, part } of pending) {
    const where = `Part "${part.id}"`;
    const parent = str(p.parent, 80);
    if (parent && seen.has(parent) && parent !== part.id) part.parent = parent;
    else if (parent) w.push(`${where}: parent "${parent}" isn't a part; put it at the top.`);
    const kind = str(p.kind, 20)?.toLowerCase().replace(/[\s-]/g, "");
    if (kind && KINDS.has(kind)) part.kind = kind as Part["kind"];
    const g = geometry(p.geometry ?? p.shape, w, where);
    if (g) part.geometry = g;
    for (const k of ["position", "rotation", "scale", "explode"] as const) { const v = vec(p[k]); if (v) part[k] = v; }
    const c = color(p.color);
    if (c) part.color = c;
    for (const k of ["metal", "rough", "opacity"] as const) { const v = num(p[k], 0, 1); if (v !== undefined) part[k] = v; }
    if (isObj(p.repeat)) {
      const count = Math.round(num(p.repeat.count, 1, 512) ?? 0), offset = vec(p.repeat.offset);
      if (count >= 1 && offset) {
        part.repeat = { count, offset };
        const c2 = Math.round(num(p.repeat.count2, 1, 512) ?? 0), o2 = vec(p.repeat.offset2);
        if (c2 >= 1 && o2) { part.repeat.count2 = c2; part.repeat.offset2 = o2; }
        if (count * (part.repeat.count2 ?? 1) > 2048) { part.repeat = { count: Math.min(count, 64), offset, ...(c2 && o2 ? { count2: Math.min(c2, 32), offset2: o2 } : {}) }; w.push(`${where}: too many copies; trimmed.`); }
      }
    }
    for (const k of ["function", "material", "description"] as const) { const v = str(p[k], k === "description" ? 1200 : 400); if (v) part[k] = v; }
    const fin = str(p.finish, 40)?.toLowerCase().replace(/[\s_]+/g, "-");
    if (fin && isFinishKind(fin)) part.finish = fin;
    else if (fin) w.push(`${where}: unknown finish "${fin}"; worked out from the material instead.`);
    if (Array.isArray(p.connects)) {
      const c2 = p.connects.map((x) => str(x, 160)).filter((x): x is string => !!x).slice(0, 16);
      if (c2.length) part.connects = c2;
    }
    if (isObj(p.specs)) {
      const sp: Record<string, string> = {};
      for (const [k, v] of Object.entries(p.specs).slice(0, 16)) { const vs = typeof v === "number" ? String(v) : str(v, 120); if (vs) sp[k.slice(0, 60)] = vs; }
      if (Object.keys(sp).length) part.specs = sp;
    }
    const a = anims(p.anim ?? p.motion, w, where);
    if (a) part.anim = a;
    const d = modelId(p.detail);
    if (d) part.detail = d;
    if (p.expand === true) part.expand = true;
  }

  // Break parent cycles.
  const byId = new Map(parts.map((p) => [p.id, p]));
  for (const p of parts) {
    const trail = new Set<string>([p.id]);
    let cur = p.parent;
    while (cur) {
      if (trail.has(cur)) { w.push(`Part "${p.id}" was its own ancestor; moved it to the top.`); delete p.parent; break; }
      trail.add(cur);
      cur = byId.get(cur)?.parent;
    }
  }

  const ids = new Set(parts.map((p) => p.id));
  const steps = (Array.isArray(raw.steps) ? raw.steps.slice(0, 60) : []).map((s: unknown, i: number) => step(s, ids, i)).filter((s): s is Step => !!s);
  if (Array.isArray(raw.steps) && steps.length < Math.min(raw.steps.length, 60)) w.push("Dropped walkthrough steps that had no narration.");

  const scene: Scene = { format: FORMAT, id, title, parts, steps };
  const summary = str(raw.summary, 800);
  if (summary) scene.summary = summary;
  const pm = modelId(raw.parentModel);
  if (pm && pm !== id) scene.parentModel = pm;
  const units = str(raw.units, 40);
  if (units) scene.units = units;
  if (isObj(raw.camera)) {
    const p = vec(raw.camera.position), t = vec(raw.camera.target);
    if (p && t) scene.camera = { position: p, target: t };
  }
  if (isObj(raw.cycle)) {
    const seconds = num(raw.cycle.seconds, 0.2, 3600) ?? 4;
    scene.cycle = { seconds, ...(str(raw.cycle.label, 40) ? { label: str(raw.cycle.label, 40) } : {}), ...(num(raw.cycle.scale, 0, 1e6) ? { scale: num(raw.cycle.scale, 0, 1e6) } : {}) };
  }
  if (Array.isArray(raw.sources)) {
    const s = raw.sources.map((x) => str(x, 300)).filter((x): x is string => !!x).slice(0, 12);
    if (s.length) scene.sources = s;
  }
  return { scene, warnings: w };
}

// ---- Tree and motion (shared by the viewer and the tests) --------------------

export type Tree = { roots: string[]; children: Map<string, string[]>; byId: Map<string, Part> };

export function tree(scene: Scene): Tree {
  const byId = new Map(scene.parts.map((p) => [p.id, p]));
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const p of scene.parts) {
    if (p.parent && byId.has(p.parent)) {
      const l = children.get(p.parent) ?? [];
      l.push(p.id);
      children.set(p.parent, l);
    } else roots.push(p.id);
  }
  return { roots, children, byId };
}

/** The part and everything under it. */
export function subtree(t: Tree, id: string): string[] {
  const out: string[] = [];
  const walk = (x: string) => { out.push(x); for (const c of t.children.get(x) ?? []) walk(c); };
  if (t.byId.has(id)) walk(id);
  return out;
}

/** Ancestors from the top down to the part itself. */
export function pathTo(t: Tree, id: string): string[] {
  const out: string[] = [];
  let cur: string | undefined = id;
  const guard = new Set<string>();
  while (cur && t.byId.has(cur) && !guard.has(cur)) { guard.add(cur); out.unshift(cur); cur = t.byId.get(cur)!.parent; }
  return out;
}

/** The level a part sits at, given or worked out from its depth. */
export function levelOf(t: Tree, id: string): NonNullable<Part["kind"]> {
  const k = t.byId.get(id)?.kind;
  if (k) return k;
  const d = pathTo(t, id).length;
  return d <= 1 ? (t.children.get(id)?.length ? "assembly" : "part") : d === 2 ? (t.children.get(id)?.length ? "assembly" : "part") : "subpart";
}

const TAU = Math.PI * 2;
const frac = (x: number) => x - Math.floor(x);
/** 0..1 smooth bump inside [a, b] (wraps around the cycle), else 0. */
export function windowLevel(t: number, [a, b]: [number, number]): number {
  const len = b - a;
  if (len <= 0) return 0;
  const x = frac(frac(t) - a);
  if (x > len) return 0;
  return Math.sin((Math.PI * x) / len) ** 2;
}

export type Pose = { offset: Vec3; rot: { axis: Vec3; angle: number }[]; glow: number; glowColor?: string; fade?: boolean };

/** Where a part's motion puts it at cycle time t (offset in parent space, extra rotations in radians). */
export function pose(anims: Anim[] | undefined, t: number): Pose {
  const out: Pose = { offset: [0, 0, 0], rot: [], glow: 0 };
  if (!anims) return out;
  const add = (ax: Vec3, d: number) => { out.offset = [out.offset[0] + ax[0] * d, out.offset[1] + ax[1] * d, out.offset[2] + ax[2] * d]; };
  for (const a of anims) {
    switch (a.type) {
      case "rotate": out.rot.push({ axis: a.axis, angle: TAU * (a.turns * t + (a.phase ?? 0)) }); break;
      case "tick": {
        const per = 1 / a.steps;
        const x = frac(t + (a.phase ?? 0));
        const k = Math.floor(x / per);
        const inStep = (x - k * per) / per;
        // Each jump happens in the first fifth of its slot: quick, then still.
        const e = Math.min(1, inStep / 0.2);
        const eased = e * e * (3 - 2 * e);
        out.rot.push({ axis: a.axis, angle: TAU * (a.turns / a.steps) * (k + eased) });
        break;
      }
      case "oscillate": out.rot.push({ axis: a.axis, angle: (a.amplitude * Math.PI / 180) * Math.sin(TAU * (a.count * t + (a.phase ?? 0))) }); break;
      case "slide": add(a.axis, a.amplitude * Math.sin(TAU * (a.count * t + (a.phase ?? 0)))); break;
      case "piston": case "rod": {
        const th = TAU * (a.turns * t + (a.phase ?? 0));
        const s = a.r * Math.sin(th);
        const y = a.r * Math.cos(th) + Math.sqrt(a.l * a.l - s * s);
        add(a.axis, y - (a.r + a.l));
        if (a.type === "rod") out.rot.push({ axis: a.pivot, angle: -Math.asin(s / a.l) });
        break;
      }
      case "lift": add(a.axis, a.lift * Math.max(...a.windows.map((w) => windowLevel(t, w)))); break;
      case "glow": {
        out.glow = Math.max(out.glow, ...a.windows.map((w) => windowLevel(t, w)));
        if (a.color) out.glowColor = a.color;
        if (a.fade) out.fade = true;
        break;
      }
    }
  }
  return out;
}

/** How long a step lasts: its own duration, or long enough to say the narration. */
export function stepSeconds(s: Step): number {
  if (s.duration) return s.duration;
  const words = s.say.split(/\s+/).filter(Boolean).length;
  return Math.min(30, Math.max(4, words / 2.6 + 1.2));
}

/** A short plain-text description of a scene for the assistant's context. */
export function describeScene(s: Scene, selected?: string | null): string {
  const t = tree(s);
  const lines = [`Model "${s.title}" (id ${s.id}, ${s.parts.length} parts, ${s.steps.length} walkthrough steps).`];
  if (s.summary) lines.push(s.summary);
  const walk = (id: string, depth: number) => {
    if (depth > 3) return;
    const p = t.byId.get(id)!;
    lines.push(`${"  ".repeat(depth)}- ${p.name} [${id}]${p.function ? `: ${p.function}` : ""}${p.detail ? ` (deeper model: ${p.detail})` : ""}`);
    for (const c of (t.children.get(id) ?? []).slice(0, 24)) walk(c, depth + 1);
  };
  for (const r of t.roots.slice(0, 40)) walk(r, 0);
  if (selected && t.byId.has(selected)) {
    const p = t.byId.get(selected)!;
    lines.push(`The user has "${p.name}" [${p.id}] selected.${p.material ? ` Material: ${p.material}.` : ""}`);
  }
  return lines.join("\n").slice(0, 6000);
}
