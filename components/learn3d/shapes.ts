/**
 * Procedural part shapes for the 3D viewer, built the way real parts look:
 * machined edges are rounded or chamfered, gears have curved (involute-style)
 * flanks, chamfered faces and spoked "crossings", bolts have hex heads and real
 * threads. Light catches those edges, which is most of what makes a render read
 * as metal instead of a diagram.
 *
 * Each builder also returns a plain version of the shape, used only for the thin
 * outline the viewer draws, so outlines stay crisp (one line per real edge)
 * instead of tracing every facet of a rounded corner.
 *
 * three.js is passed in (it is loaded lazily by the viewer), so nothing here
 * touches the app's startup bundle.
 */

import type { Geometry } from "@/lib/learn3d/scene";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type ShapeKit = {
  T: Any;
  RoundedBoxGeometry: Any;
  mergeGeometries: (g: Any[], useGroups?: boolean) => Any;
  toCreasedNormals: (g: Any, creaseAngle?: number) => Any;
};

/** What to draw, and (optionally) a plain version to take the outline from. */
export type Built = { geo: Any; edge?: Any };

/** Faces meeting at less than this angle shade smooth; sharper corners stay sharp. */
const CREASE = (35 * Math.PI) / 180;

/**
 * Round the corners of a 2D polyline with small quadratic arcs (the first and last
 * points stay put). The radius is capped at a share of each neighbouring segment,
 * so short segments never fold over.
 */
export function fillet(pts: [number, number][], r: number, seg = 4): [number, number][] {
  const out: [number, number][] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i], [ax, ay] = pts[i - 1], [bx, by] = pts[i + 1];
    const la = Math.hypot(ax - px, ay - py), lb = Math.hypot(bx - px, by - py);
    const rr = Math.min(r, la * 0.45, lb * 0.45);
    if (rr <= 1e-7 || la < 1e-9 || lb < 1e-9) { out.push([px, py]); continue; }
    const s0: [number, number] = [px + ((ax - px) / la) * rr, py + ((ay - py) / la) * rr];
    const s1: [number, number] = [px + ((bx - px) / lb) * rr, py + ((by - py) / lb) * rr];
    for (let k = 0; k <= seg; k++) {
      const t = k / seg, u = 1 - t;
      out.push([u * u * s0[0] + 2 * u * t * px + t * t * s1[0], u * u * s0[1] + 2 * u * t * py + t * t * s1[1]]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * A lathe's own UVs run round and along the profile, which smears a texture across
 * flat end faces. Faces that look up or down get flat, top-down UVs instead (like a
 * plain cylinder's caps), so perlage circles and turned-metal grain sit right on them.
 */
function capUvs(geo: Any, r: number): Any {
  const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
  if (!pos || !nor || !uv) return geo;
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(nor.getY(i)) < 0.7) continue;
    uv.setXY(i, pos.getX(i) / (2 * r) + 0.5, pos.getZ(i) / (2 * r) + 0.5);
  }
  uv.needsUpdate = true;
  return geo;
}

/** The outline of a gear in the x-y plane: curved flanks, a rounded tip, the root circle between teeth. */
export function gearProfile(teeth: number, radius: number, toothDepth?: number): { pts: [number, number][]; root: number; tip: number; depth: number } {
  const n = teeth, R = radius;
  const d = toothDepth ?? Math.min(R * 0.25, (2.2 * R) / n);
  const ro = R + d * 0.45, rr = Math.max(R * 0.2, R - d * 0.55);
  const p = (Math.PI * 2) / n;
  const hr = 0.27 * p, ht = 0.12 * p;
  const F = 4;
  const pts: [number, number][] = [];
  const at = (r: number, a: number): [number, number] => [r * Math.cos(a), r * Math.sin(a)];
  for (let i = 0; i < n; i++) {
    const c = i * p;
    // Leading flank, root to tip: the half-width narrows faster near the root, like an involute.
    for (let k = 0; k <= F; k++) {
      const f = k / F;
      pts.push(at(rr + (ro - rr) * f, c - (hr - (hr - ht) * Math.pow(f, 0.75))));
    }
    // A slightly domed tip.
    pts.push(at(ro + d * 0.02, c));
    for (let k = F; k >= 0; k--) {
      const f = k / F;
      pts.push(at(rr + (ro - rr) * f, c + (hr - (hr - ht) * Math.pow(f, 0.75))));
    }
    // Root circle to the next tooth (its first point is the next tooth's root corner).
    for (let k = 1; k <= 2; k++) pts.push(at(rr, c + hr + ((p - 2 * hr) * k) / 3));
  }
  return { pts, root: rr, tip: ro, depth: d };
}

/** Windows cut between hub and rim, leaving `spokes` arms: a watch wheel's "crossings". */
export function spokeWindows(spokes: number, hub: number, rim: number, arm: number): [number, number][][] {
  const out: [number, number][][] = [];
  const step = (Math.PI * 2) / spokes;
  for (let j = 0; j < spokes; j++) {
    const a0 = j * step + Math.PI / 2, a1 = a0 + step;
    const hi0 = a0 + arm / hub, hi1 = a1 - arm / hub;
    const ro0 = a0 + arm / rim, ro1 = a1 - arm / rim;
    if (hi1 - hi0 < 0.15 || ro1 - ro0 < 0.15) continue;
    const w: [number, number][] = [];
    const N = 12;
    for (let k = 0; k <= N; k++) { const a = hi0 + ((hi1 - hi0) * k) / N; w.push([hub * Math.cos(a), hub * Math.sin(a)]); }
    for (let k = 0; k <= N * 2; k++) { const a = ro1 - ((ro1 - ro0) * k) / (N * 2); w.push([rim * Math.cos(a), rim * Math.sin(a)]); }
    out.push(w);
  }
  return out;
}

export function buildShape(k: ShapeKit, g: Geometry): Built | null {
  const T = k.T;
  const v2 = (pts: [number, number][]) => pts.map(([x, y]) => new T.Vector2(x, y));

  switch (g.type) {
    case "box": {
      const [x, y, z] = g.size;
      const m = Math.min(x, y, z);
      const r = Math.min(g.radius ?? m * 0.12, m * 0.49);
      if (r < m * 0.01) return { geo: new T.BoxGeometry(x, y, z) };
      return { geo: new k.RoundedBoxGeometry(x, y, z, 3, r), edge: new T.BoxGeometry(x, y, z) };
    }
    case "cylinder": {
      const r = g.radius, rt = g.radiusTop ?? g.radius, h = g.height, seg = g.segments ?? 40;
      if (seg < 12) return { geo: new T.CylinderGeometry(rt, r, h, seg) }; // deliberately faceted: keep it crisp
      const c = Math.min(r, rt > 1e-4 ? rt : r, h) * 0.12;
      const pts: [number, number][] = rt > 1e-4 ? [[0, -h / 2], [r, -h / 2], [rt, h / 2], [0, h / 2]] : [[0, -h / 2], [r, -h / 2], [0, h / 2]];
      return { geo: capUvs(new T.LatheGeometry(v2(fillet(pts, c)), seg), Math.max(r, rt)), edge: new T.CylinderGeometry(rt, r, h, seg) };
    }
    case "cone": {
      const c = Math.min(g.radius, g.height) * 0.1;
      return { geo: new T.LatheGeometry(v2(fillet([[0, -g.height / 2], [g.radius, -g.height / 2], [0, g.height / 2]], c)), 40), edge: new T.ConeGeometry(g.radius, g.height, 40) };
    }
    case "tube": {
      const h = g.height / 2, seg = g.segments ?? 48;
      const loop: [number, number][] = [[g.inner, 0], [g.inner, -h], [g.outer, -h], [g.outer, h], [g.inner, h], [g.inner, 0]];
      const c = Math.min(g.outer - g.inner, g.height) * 0.14;
      const plain = [[g.inner, -h], [g.outer, -h], [g.outer, h], [g.inner, h], [g.inner, -h]] as [number, number][];
      return { geo: capUvs(new T.LatheGeometry(v2(fillet(loop, c)), seg), g.outer), edge: new T.LatheGeometry(v2(plain), seg) };
    }
    case "gear": return gear(k, g);
    case "bolt": return bolt(k, g);
    case "hex": {
      const bt = g.height * 0.1, bs = g.radius * 0.06;
      const make = (bevel: boolean) => {
        const s = hexShape(T, g.radius);
        if (g.bore) { const hole = new T.Path(); hole.absarc(0, 0, g.bore, 0, Math.PI * 2, true); s.holes.push(hole); }
        const depth = bevel ? Math.max(g.height - 2 * bt, g.height * 0.2) : g.height;
        const geo = new T.ExtrudeGeometry(s, bevel ? { depth, bevelEnabled: true, bevelThickness: bt, bevelSize: bs, bevelOffset: -bs, bevelSegments: 2, curveSegments: 24 } : { depth, bevelEnabled: false, curveSegments: 24 });
        geo.rotateX(-Math.PI / 2);
        geo.translate(0, -depth / 2, 0);
        return geo;
      };
      return { geo: k.toCreasedNormals(make(true), CREASE), edge: make(false) };
    }
    case "sphere": return { geo: new T.SphereGeometry(g.radius, 64, 40) };
    case "torus": return { geo: new T.TorusGeometry(g.radius, g.tube, 28, 120, ((g.arc ?? 360) * Math.PI) / 180) };
    case "capsule": return { geo: new T.CapsuleGeometry(g.radius, g.length, 12, 40) };
    case "lathe": return lathe(k, g);
    case "extrude": return extrude(k, g);
    case "sweep": return sweep(k, g);
    case "helix": {
      const h = g.pitch * g.turns;
      const curve = new T.Curve();
      curve.getPoint = (u: number, out = new T.Vector3()) => out.set(g.radius * Math.cos(u * g.turns * Math.PI * 2), -h / 2 + u * h, g.radius * Math.sin(u * g.turns * Math.PI * 2));
      return { geo: new T.TubeGeometry(curve, Math.min(900, Math.ceil(g.turns * 28)), g.wire, 8, false) };
    }
    case "spiral": {
      const curve = new T.Curve();
      curve.getPoint = (u: number, out = new T.Vector3()) => {
        const r = g.inner + (g.outer - g.inner) * u, a = u * g.turns * Math.PI * 2;
        return out.set(r * Math.cos(a), r * Math.sin(a), 0);
      };
      return { geo: new T.TubeGeometry(curve, Math.min(1200, Math.ceil(g.turns * 40)), g.wire, 6, false) };
    }
    case "glb": return null;
  }
  return null;
}

/**
 * A turned part. The profile runs from the axis out and back (or any open run of [r, y]). Corners get a
 * small turned radius unless `round` says otherwise, and normals are creased so shoulders stay crisp
 * while the curved faces shade smooth.
 */
function lathe(k: ShapeKit, g: Extract<Geometry, { type: "lathe" }>): Built {
  const T = k.T;
  const prof = g.profile;
  const ys = prof.map((p) => p[1]), rs = prof.map((p) => p[0]);
  const span = Math.max(Math.max(...ys) - Math.min(...ys), Math.max(...rs), 1e-3);
  const round = g.round ?? span * 0.012;
  const pts = round > 1e-6 && prof.length > 2 ? fillet(prof, round, 4) : prof;
  const seg = g.segments ?? 72, arc = ((g.arc ?? 360) * Math.PI) / 180;
  const v = (p: [number, number][]) => p.map(([x, y]) => new T.Vector2(Math.max(0, x), y));
  const geo = new T.LatheGeometry(v(pts), seg, 0, arc);
  return { geo: capUvs(k.toCreasedNormals(geo, CREASE), Math.max(...rs, 1e-3)), edge: new T.LatheGeometry(v(prof), Math.min(seg, 48), 0, arc) };
}

/** A plate cut to an outline, with holes, rounded corners and bevelled faces, `depth` thick along z (centred). */
function extrude(k: ShapeKit, g: Extract<Geometry, { type: "extrude" }>): Built {
  const T = k.T;
  const xs = g.shape.map((p) => p[0]), ys = g.shape.map((p) => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-3);
  const closed = (p: [number, number][]) => { const a = p[0], b = p[p.length - 1]; return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9 ? p : [...p, a]; };
  const rounded = (p: [number, number][], r: number) => {
    if (r <= 1e-6) return p;
    // Round every corner, the start included: rotate so the start sits mid-edge first.
    const c = closed(p), m: [number, number] = [(c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2];
    return fillet([m, ...c.slice(1), m], r, 4);
  };
  const v = (p: [number, number][]) => p.map(([x, y]) => new T.Vector2(x, y));
  const r = g.round ?? size * 0.015;
  const make = (bevel: boolean) => {
    const s = new T.Shape(v(rounded(g.shape, r)));
    for (const h of g.holes ?? []) s.holes.push(new T.Path(v(rounded(h, Math.min(r, size * 0.01)))));
    const bt = bevel ? (g.bevel ?? Math.min(g.depth * 0.12, size * 0.02)) : 0;
    const depth = Math.max(g.depth - 2 * bt, g.depth * 0.1);
    const geo = new T.ExtrudeGeometry(s, bt > 1e-6
      ? { depth, bevelEnabled: true, bevelThickness: bt, bevelSize: bt * 0.9, bevelOffset: -bt * 0.9, bevelSegments: 3, curveSegments: 16 }
      : { depth: g.depth, bevelEnabled: false, curveSegments: 16 });
    geo.translate(0, 0, -(bt > 1e-6 ? depth : g.depth) / 2);
    return geo;
  };
  return { geo: k.toCreasedNormals(make(true), CREASE), edge: make(false) };
}

/** A smooth tube through the points (a centripetal Catmull-Rom curve), tapered if asked, with rounded ends. */
function sweep(k: ShapeKit, g: Extract<Geometry, { type: "sweep" }>): Built {
  const T = k.T;
  const pts = g.points.map(([x, y, z]) => new T.Vector3(x, y, z));
  const curve = new T.CatmullRomCurve3(pts, !!g.closed, "centripetal", 0.5);
  const len = curve.getLength();
  const r0 = g.radius, r1 = g.radiusEnd ?? g.radius;
  const tubular = Math.max(24, Math.min(1200, Math.ceil((len / Math.max(Math.min(r0, r1), 1e-3)) * 1.5), pts.length * 24));
  const radial = 20;
  const geo = new T.TubeGeometry(curve, tubular, Math.max(r0, r1), radial, !!g.closed);
  if (Math.abs(r0 - r1) > 1e-9) {
    // Taper: pull each ring towards its centre point on the curve.
    const pos = geo.attributes.position, c = new T.Vector3(), p = new T.Vector3();
    const R = Math.max(r0, r1);
    for (let i = 0; i <= tubular; i++) {
      const u = i / tubular, rr = r0 + (r1 - r0) * u;
      curve.getPointAt(Math.min(1, u), c);
      for (let j = 0; j <= radial; j++) {
        const idx = i * (radial + 1) + j;
        p.fromBufferAttribute(pos, idx).sub(c).multiplyScalar(rr / R).add(c);
        pos.setXYZ(idx, p.x, p.y, p.z);
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }
  if (g.closed && !g.inner) return { geo };
  const flat = (x: Any) => (x.index ? x.toNonIndexed() : x);
  if (g.inner) {
    // Hollow: an inner wall facing inwards, and flat rings closing the wall's thickness at each open end.
    const inside = flat(new T.TubeGeometry(curve, tubular, g.inner, radial, !!g.closed));
    const p = inside.attributes.position, n = inside.attributes.normal, uvA = inside.attributes.uv;
    for (let i = 0; i < p.count; i += 3) {
      for (const a of [p, n, uvA]) { const s = a.itemSize; for (let c = 0; c < s; c++) { const t = a.array[(i + 1) * s + c]; a.array[(i + 1) * s + c] = a.array[(i + 2) * s + c]; a.array[(i + 2) * s + c] = t; } }
    }
    for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
    const parts = [flat(geo), inside];
    if (!g.closed) {
      for (const [u, r, sign] of [[0, r0, -1], [1, r1, 1]] as [number, number, number][]) {
        const ring = new T.RingGeometry(g.inner, r, radial * 2, 1);
        const at = curve.getPointAt(u), tan = curve.getTangentAt(u).multiplyScalar(sign);
        ring.lookAt(tan);
        ring.translate(at.x, at.y, at.z);
        parts.push(flat(ring));
      }
    }
    for (const x of parts) if (x.attributes.uv2) x.deleteAttribute("uv2");
    return { geo: k.mergeGeometries(parts, false) ?? geo };
  }
  const cap = (at: Any, r: number) => { const s = new T.SphereGeometry(r, radial, 12); s.translate(at.x, at.y, at.z); return flat(s); };
  for (const a of ["normal", "uv"]) if (!geo.attributes[a]) return { geo };
  const merged = k.mergeGeometries([flat(geo), cap(curve.getPointAt(0), r0), cap(curve.getPointAt(1), r1)], false);
  return { geo: merged ?? geo };
}

function hexShape(T: Any, rc: number): Any {
  const s = new T.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + Math.PI / 6;
    if (i === 0) s.moveTo(rc * Math.cos(a), rc * Math.sin(a)); else s.lineTo(rc * Math.cos(a), rc * Math.sin(a));
  }
  s.closePath();
  return s;
}

function gear(k: ShapeKit, g: Extract<Geometry, { type: "gear" }>): Built {
  const T = k.T;
  const prof = gearProfile(g.teeth, g.radius, g.toothDepth);
  const make = (bevel: boolean) => {
    const s = new T.Shape(prof.pts.map(([x, y]) => new T.Vector2(x, y)));
    if (g.bore && g.bore > 0) { const hole = new T.Path(); hole.absarc(0, 0, g.bore, 0, Math.PI * 2, true); s.holes.push(hole); }
    if (g.spokes && g.spokes >= 2) {
      const hub = Math.max((g.bore ?? 0) * 2.2, g.radius * 0.2);
      const rim = prof.root - Math.max(prof.depth * 1.1, g.radius * 0.1);
      if (rim - hub > g.radius * 0.18) {
        const arm = Math.max(g.radius * 0.045, (rim - hub) * 0.11);
        for (const w of spokeWindows(g.spokes, hub, rim, arm)) s.holes.push(new T.Path(fillet([...w, w[0]], arm * 0.5, 3).map(([x, y]) => new T.Vector2(x, y))));
      }
    }
    const bt = Math.min(g.thickness * 0.14, prof.depth * 0.25), bs = Math.min(prof.depth * 0.12, g.thickness * 0.12);
    const depth = bevel ? Math.max(g.thickness - 2 * bt, g.thickness * 0.3) : g.thickness;
    const geo = new T.ExtrudeGeometry(s, bevel
      ? { depth, bevelEnabled: true, bevelThickness: bt, bevelSize: bs, bevelOffset: -bs, bevelSegments: 3, curveSegments: 10 }
      : { depth, bevelEnabled: false, curveSegments: 6 });
    geo.translate(0, 0, -depth / 2);
    return geo;
  };
  return { geo: k.toCreasedNormals(make(true), CREASE), edge: make(false) };
}

function bolt(k: ShapeKit, g: Extract<Geometry, { type: "bolt" }>): Built {
  const T = k.T;
  const r = g.radius, L = g.length;
  const H = g.head ?? r * 0.75;
  const rc = r * 1.85;
  const parts: Any[] = [];
  const edges: Any[] = [];
  const flat = (geo: Any) => (geo.index ? geo.toNonIndexed() : geo);
  if (H > 0) {
    const bt = H * 0.14, bs = rc * 0.07;
    const depth = Math.max(H - 2 * bt, H * 0.3);
    const head = new T.ExtrudeGeometry(hexShape(T, rc), { depth, bevelEnabled: true, bevelThickness: bt, bevelSize: bs, bevelOffset: -bs, bevelSegments: 2 });
    head.rotateX(-Math.PI / 2);
    head.translate(0, bt, 0);
    parts.push(k.toCreasedNormals(head, CREASE));
    const he = new T.ExtrudeGeometry(hexShape(T, rc), { depth: H, bevelEnabled: false });
    he.rotateX(-Math.PI / 2);
    edges.push(flat(he));
  }
  // Shank with a chamfered tip.
  const top = H > 0 ? 0.001 : 0;
  const shank = new T.LatheGeometry(fillet([[0, -L], [r * 0.78, -L], [r, -L + r * 0.22], [r, top], [0, top]], r * 0.08).map(([x, y]) => new T.Vector2(x, y)), 24);
  parts.push(flat(shank));
  const se = new T.CylinderGeometry(r, r, L, 24);
  se.translate(0, -L / 2, 0);
  edges.push(flat(se));
  if (g.thread !== false && L > r * 1.2) {
    const y0 = -L + r * 0.3, y1 = H > 0 ? -Math.min(L * 0.3, Math.max(L - r * 1.5, 0)) : -r * 0.25;
    const pitch = r * 0.38;
    const turns = Math.max(1, (y1 - y0) / pitch);
    const curve = new T.Curve();
    curve.getPoint = (u: number, out = new T.Vector3()) => out.set(r * 0.96 * Math.cos(u * turns * Math.PI * 2), y0 + u * (y1 - y0), r * 0.96 * Math.sin(u * turns * Math.PI * 2));
    parts.push(flat(new T.TubeGeometry(curve, Math.min(1400, Math.ceil(turns * 24)), r * 0.09, 5, false)));
  }
  const geo = k.mergeGeometries(parts, false);
  const edge = k.mergeGeometries(edges, false);
  for (const p of [...parts, ...edges]) p.dispose?.();
  return { geo, edge };
}
