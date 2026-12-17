/**
 * Real-world surface finishes for the 3D view's Studio look. A part's finish comes
 * from (in order) its own `finish`, its own material text, its colour when that is
 * one of the shared palette colours, then the nearest ancestor's material text.
 * Pure data and string matching, so it is testable without WebGL.
 */

import type { Part } from "./scene";

export type Grain = "none" | "brushed" | "turned" | "cast" | "perlage" | "pcb";

export type Finish = {
  /** Albedo, linear-ish sRGB hex. Metals use the measured colour of the metal. */
  color: string;
  metal: number;
  rough: number;
  /** 0..1 lacquer / polish layer on top. */
  clearcoat?: number;
  clearcoatRough?: number;
  /** See-through solids (glass, ruby). */
  transmission?: number;
  ior?: number;
  thickness?: number;
  /** Stretched highlights along the grain (brushed and turned metal). */
  anisotropy?: number;
  grain: Grain;
  /** Bump strength for the grain texture. */
  bump?: number;
  /** Keep the part's own colour instead of the finish colour (paints, plastics, coatings). */
  keepColor?: boolean;
  label: string;
};

export const FINISHES = {
  "steel": { color: "#c4c7c7", metal: 1, rough: 0.34, anisotropy: 0.55, grain: "brushed", bump: 0.6, label: "Brushed steel" },
  "polished-steel": { color: "#d6d9da", metal: 1, rough: 0.12, clearcoat: 0.2, grain: "turned", bump: 0.25, label: "Polished hardened steel" },
  "dark-steel": { color: "#6d7274", metal: 0.8, rough: 0.4, grain: "turned", bump: 0.4, label: "Blackened / nitrided steel" },
  "blued-steel": { color: "#2f4a8a", metal: 1, rough: 0.18, clearcoat: 0.3, grain: "none", label: "Heat-blued steel" },
  "cast-iron": { color: "#8a8d8c", metal: 0.55, rough: 0.6, grain: "cast", bump: 1, label: "Cast iron" },
  "aluminium": { color: "#d3d6d8", metal: 1, rough: 0.4, anisotropy: 0.35, grain: "turned", bump: 0.5, label: "Machined aluminium" },
  "cast-aluminium": { color: "#c4c7c8", metal: 0.7, rough: 0.55, grain: "cast", bump: 0.9, label: "Cast aluminium" },
  "anodised": { color: "#30363a", metal: 0.6, rough: 0.38, clearcoat: 0.4, clearcoatRough: 0.3, grain: "brushed", bump: 0.3, keepColor: true, label: "Anodised aluminium" },
  "brass": { color: "#d4b26a", metal: 1, rough: 0.26, grain: "turned", bump: 0.35, label: "Brass" },
  "gilded": { color: "#e2c06a", metal: 1, rough: 0.3, clearcoat: 0.3, grain: "brushed", bump: 0.3, label: "Gilded brass, perlage" },
  "rhodium": { color: "#dadcdc", metal: 1, rough: 0.2, clearcoat: 0.3, grain: "perlage", bump: 0.5, label: "Rhodium plating, perlage" },
  "gold": { color: "#f1c75a", metal: 1, rough: 0.16, grain: "none", label: "Gold" },
  "copper": { color: "#e0936a", metal: 1, rough: 0.3, grain: "brushed", bump: 0.4, label: "Copper" },
  "nickel-copper": { color: "#cfcac0", metal: 1, rough: 0.28, grain: "brushed", bump: 0.4, label: "Nickel-plated copper" },
  "bronze": { color: "#b98a55", metal: 1, rough: 0.32, grain: "turned", bump: 0.35, label: "Bronze" },
  "ruby": { color: "#d0204e", metal: 0, rough: 0.05, transmission: 0.55, ior: 1.77, thickness: 0.4, clearcoat: 1, grain: "none", label: "Synthetic ruby" },
  "glass": { color: "#e8f4f0", metal: 0, rough: 0.03, transmission: 0.92, ior: 1.5, thickness: 0.3, grain: "none", label: "Glass" },
  "silicon": { color: "#3a4a63", metal: 0.55, rough: 0.14, clearcoat: 0.6, grain: "none", label: "Polished silicon" },
  "package": { color: "#1d2221", metal: 0.05, rough: 0.55, grain: "cast", bump: 0.2, label: "Epoxy package" },
  "pcb": { color: "#1f4a36", metal: 0.1, rough: 0.42, clearcoat: 0.5, clearcoatRough: 0.25, grain: "pcb", bump: 0.3, label: "FR-4 board, solder mask" },
  "rubber": { color: "#1c1e1e", metal: 0, rough: 0.85, grain: "cast", bump: 0.3, label: "Rubber" },
  "ceramic": { color: "#ece8de", metal: 0, rough: 0.3, clearcoat: 0.5, grain: "none", label: "Ceramic" },
  "plastic": { color: "#2a2e2d", metal: 0, rough: 0.45, clearcoat: 0.15, grain: "none", keepColor: true, label: "Plastic" },
  "paint": { color: "#3a3f3d", metal: 0.15, rough: 0.4, clearcoat: 0.6, clearcoatRough: 0.2, grain: "none", keepColor: true, label: "Painted / coated" },
} as const satisfies Record<string, Finish>;

export type FinishKind = keyof typeof FINISHES;
export const FINISH_KINDS = Object.keys(FINISHES) as FinishKind[];

export function isFinishKind(v: unknown): v is FinishKind {
  return typeof v === "string" && v in FINISHES;
}

/** Material words → finish. The material named first in the text wins ("Steel, with two ruby stones" is steel); on a tie, the more specific pattern listed first. */
const TEXT: [RegExp, FinishKind][] = [
  [/\bruby|corundum|sapphire\b/i, "ruby"],
  [/\bglass\b(?!.*(fibre|fiber|epoxy))|crystal/i, "glass"],
  [/\bfr-?4\b|glass-?epoxy|circuit board|\bpcb\b|solder mask/i, "pcb"],
  [/\bsilicon\b|wafer/i, "silicon"],
  [/\brubber|elastomer|neoprene|\bseal\b/i, "rubber"],
  [/ceramic|alumina|porcelain/i, "ceramic"],
  [/\bfbga|\bbga\b|epoxy|package|mould compound|mold compound/i, "package"],
  [/rhodium/i, "rhodium"],
  [/gilded|gilt|gold-plated/i, "gilded"],
  [/\bgold\b/i, "gold"],
  [/\bblued\b|blue steel/i, "blued-steel"],
  [/nickel-plated copper|nickel plated copper/i, "nickel-copper"],
  [/\bbrass\b|cuzn/i, "brass"],
  [/bronze|glucydur|cusn|beryllium/i, "bronze"],
  [/copper/i, "copper"],
  [/anodi[sz]ed/i, "anodised"],
  [/cast al|cast alu|\ba356\b|die-?cast/i, "cast-aluminium"],
  [/alumin(i)?um|\b2618\b|\b6061\b|\b7075\b/i, "aluminium"],
  [/cast iron|grey iron|gray iron|chilled iron|\biron\b/i, "cast-iron"],
  [/nitride|black oxide|blackened|parkeri|ferrite|graphite|moly\b/i, "dark-steel"],
  [/polished|hardened|chrome|ground\b/i, "polished-steel"],
  [/nivarox|nivaflex|invar|alloy spring|spring steel/i, "polished-steel"],
  [/steel|stainless|titanium/i, "steel"],
  [/plastic|nylon|polymer|abs\b|polycarbonate|resin/i, "plastic"],
  [/paint|coat(ed|ing)|powder/i, "paint"],
];

export function finishFromText(text: string | undefined): FinishKind | null {
  if (!text) return null;
  let best: { at: number; k: FinishKind } | null = null;
  for (const [re, k] of TEXT) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.at)) best = { at: m.index, k };
  }
  return best?.k ?? null;
}

/** The shared palette the built-ins (and the guide's examples) use, mapped to finishes. */
const PALETTE: [string, FinishKind][] = [
  ["#8d9c95", "steel"], ["#4a5752", "dark-steel"], ["#a9b6ae", "aluminium"], ["#5f6b66", "cast-iron"],
  ["#b9a266", "brass"], ["#c9a948", "gilded"], ["#c23a5e", "ruby"], ["#c27c4c", "copper"],
  ["#1d4a37", "pcb"], ["#262c2a", "package"], ["#3d4f63", "silicon"], ["#d9e4de", "ceramic"],
];

const rgb = (hex: string): [number, number, number] | null => {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};

/** Only an exact (or near-exact) palette colour counts: an authored colour is a choice to respect. */
export function finishFromColor(hex: string | undefined): FinishKind | null {
  const c = hex ? rgb(hex) : null;
  if (!c) return null;
  for (const [p, k] of PALETTE) {
    const q = rgb(p)!;
    if (Math.hypot(c[0] - q[0], c[1] - q[1], c[2] - q[2]) <= 3) return k;
  }
  return null;
}

export type Resolved = {
  kind: FinishKind | null;
  finish: Finish | null;
  from: "finish" | "material" | "color" | "parent" | null;
  /** The colour to render: the finish's real colour, or the part's own where it should win. */
  color: string | null;
};

export function resolveFinish(p: Part, byId: Map<string, Part>): Resolved {
  const done = (kind: FinishKind | null, from: Resolved["from"]): Resolved => {
    const finish: Finish | null = kind ? FINISHES[kind] : null;
    // The part's own colour wins for paints and plastics, for a finish it inherited (a heat-tinted
    // valve, a coloured belt), and when there is no finish at all (signal paths, diagram blocks).
    const own = !!p.color && (!finish || finish.keepColor || from === "parent" || from === "finish");
    return { kind, finish, from: kind ? from : null, color: own ? p.color! : finish?.color ?? null };
  };
  if (p.finish && isFinishKind(p.finish)) return done(p.finish, "finish");
  const own = finishFromText(p.material);
  if (own) return done(own, "material");
  const col = finishFromColor(p.color);
  if (col) return done(col, "color");
  let cur = p.parent ? byId.get(p.parent) : undefined;
  for (let i = 0; cur && i < 8; i++) {
    if (cur.finish && isFinishKind(cur.finish)) return done(cur.finish, "parent");
    const k = finishFromText(cur.material);
    if (k) return done(k, "parent");
    cur = cur.parent ? byId.get(cur.parent) : undefined;
  }
  return done(null, null);
}
