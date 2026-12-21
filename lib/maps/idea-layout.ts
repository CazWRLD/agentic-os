/** Where every card on the Idea Map goes, as rings or as a tree. Pure; x and y are card centres. */
import type { Idea, IdeaMap, Level } from "./ideas";

export type Spot = { x: number; y: number; hue: number };
export type Edge = { from: string; to: string; d: string; hue: number; extra: boolean };
export type Layout = { width: number; height: number; spots: Map<string, Spot>; edges: Edge[]; unsorted: { x: number; y: number } | null };

export const TILE = 96;
const STEP = TILE + 12;
const TAU = Math.PI * 2;
const HUES = [212, 32, 278, 150, 340, 188, 52, 8];
const PAD = 100;

export function layoutIdeas(map: IdeaMap, shape: "ring" | "tree"): Layout {
  const kidsOf = new Map<string, Idea[]>();
  for (const n of map.nodes) if (n.in.length) kidsOf.set(n.in[0], [...(kidsOf.get(n.in[0]) ?? []), n]);
  const home = (id: string) => kidsOf.get(id) ?? [];
  const purposes = map.nodes.filter((n) => n.level === "purpose");
  const cols = (t: Idea) => (home(t.id).length > 4 ? 2 : 1);
  const width = (n: Idea): number => {
    if (n.level === "technique") return cols(n) * STEP + 26;
    return Math.max(150, home(n.id).reduce((s, k) => s + width(k), 0)) + (n.level === "purpose" ? 50 : 0);
  };
  const total = purposes.reduce((s, p) => s + width(p), 0) || 1;
  const rTech = Math.max(560, (total * 0.92) / TAU);
  const radius: Record<Level, number> = { purpose: rTech * 0.27, area: rTech * 0.6, technique: rTech, item: rTech + 150 };
  const row: Record<Level, number> = { purpose: 0, area: 230, technique: 460, item: 610 };
  const spots = new Map<string, Spot>();
  const angle = new Map<string, number>();

  const items = (t: Idea, mid: number, w: number, hue: number) => {
    const list = home(t.id);
    if (shape === "tree") {
      const c = cols(t);
      list.forEach((k, i) => spots.set(k.id, { x: mid + ((i % c) - (c - 1) / 2) * STEP, y: row.item + Math.floor(i / c) * STEP, hue }));
      return;
    }
    // Fill outward, as many side by side as the slice has room for at that distance.
    const middle = angle.get(t.id)!;
    for (let i = 0, r = radius.item; i < list.length; r += STEP * 1.06) {
      const now = list.slice(i, i + Math.max(1, Math.floor(((w / total) * TAU * r) / STEP)));
      now.forEach((k, j) => {
        const turn = middle + ((j - (now.length - 1) / 2) * STEP) / r;
        angle.set(k.id, turn);
        spots.set(k.id, { x: Math.cos(turn) * r, y: Math.sin(turn) * r, hue });
      });
      i += now.length;
    }
  };
  const put = (n: Idea, at: number, w: number, hue: number) => {
    const mid = at + w / 2;
    const turn = (mid / total) * TAU - Math.PI / 2;
    angle.set(n.id, turn);
    spots.set(n.id, shape === "tree" ? { x: mid, y: row[n.level], hue } : { x: Math.cos(turn) * radius[n.level], y: Math.sin(turn) * radius[n.level], hue });
    if (n.level === "technique") return items(n, mid, w, hue);
    const kids = home(n.id);
    let x = at + (w - kids.reduce((s, k) => s + width(k), 0)) / 2;
    for (const k of kids) { const kw = width(k); put(k, x, kw, hue); x += kw; }
  };
  let x = 0;
  purposes.forEach((p, i) => { const w = width(p); put(p, x, w, HUES[i % HUES.length]); x += w; });

  const box = () => {
    const b = { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity };
    for (const s of spots.values()) { b.l = Math.min(b.l, s.x); b.r = Math.max(b.r, s.x); b.t = Math.min(b.t, s.y); b.b = Math.max(b.b, s.y); }
    return spots.size ? b : { l: 0, r: 0, t: 0, b: 0 };
  };
  // Unsorted items wait in rows under the map.
  const loose = map.nodes.filter((n) => n.level === "item" && !n.in.length);
  let unsorted: Layout["unsorted"] = null;
  if (loose.length) {
    const m = box();
    const c = Math.min(loose.length, 14), cx = (m.l + m.r) / 2, top = m.b + 230;
    loose.forEach((n, i) => spots.set(n.id, { x: cx + ((i % c) - (c - 1) / 2) * STEP, y: top + Math.floor(i / c) * STEP, hue: -1 }));
    unsorted = { x: cx, y: top - TILE / 2 - 18 };
  }

  const b = box();
  const ox = PAD - b.l, oy = PAD - b.t;
  for (const s of spots.values()) { s.x += ox; s.y += oy; }
  if (unsorted) { unsorted.x += ox; unsorted.y += oy; }

  const f = (v: number) => Math.round(v * 10) / 10;
  const edges: Edge[] = [];
  for (const n of map.nodes) {
    n.in.forEach((p, i) => {
      const s = spots.get(p), e = spots.get(n.id);
      if (!s || !e) return;
      let c1, c2;
      if (shape === "tree") {
        const m = (s.y + e.y) / 2;
        c1 = [s.x, m]; c2 = [e.x, m];
      } else {
        const a1 = angle.get(p) ?? 0, a2 = angle.get(n.id) ?? a1;
        const r = (Math.hypot(s.x - ox, s.y - oy) + Math.hypot(e.x - ox, e.y - oy)) / 2;
        c1 = [ox + Math.cos(a1) * r, oy + Math.sin(a1) * r]; c2 = [ox + Math.cos(a2) * r, oy + Math.sin(a2) * r];
      }
      edges.push({ from: p, to: n.id, hue: s.hue, extra: i > 0, d: `M${f(s.x)} ${f(s.y)}C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(e.x)} ${f(e.y)}` });
    });
  }
  return { width: b.r - b.l + PAD * 2, height: b.b - b.t + PAD * 2, spots, edges, unsorted };
}
