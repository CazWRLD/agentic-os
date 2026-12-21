/**
 * What a screen is made of, counted from the page as the browser drew it. No opinion in here:
 * how many colours, text sizes, gaps and corner shapes it uses, and how much text is hard to read.
 */
export type Measure = { colours: number; gradients: number; sizes: number; fonts: number; gaps: number; corners: number; shadows: number; emoji: number; faint: number };
export const MEASURES: [keyof Measure, string][] = [
  ["colours", "Colours"], ["gradients", "Gradients"], ["sizes", "Text sizes"], ["fonts", "Typefaces"], ["gaps", "Different gaps"],
  ["corners", "Corner shapes"], ["shadows", "Shadows"], ["emoji", "Emoji"], ["faint", "Hard-to-read text"],
];

type RGBA = [number, number, number, number];
export function rgba(css: string): RGBA | null {
  const m = /^rgba?\(([^)]+)\)$/.exec(css.trim());
  if (!m) return null;
  const n = m[1].split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith("%") ? Number(x.slice(0, -1)) / 100 : Number(x)));
  return n.length >= 3 && n.every(Number.isFinite) ? [n[0], n[1], n[2], n[3] ?? 1] : null;
}
const over = (a: RGBA, b: RGBA): RGBA => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1) as RGBA;
const light = (c: RGBA) => {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(text: RGBA, back: RGBA): number {
  const a = light(over(text, back)), b = light(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
/** Near-identical shades count once: nobody sees #111 next to #121212. */
export function distinct(list: RGBA[]): number {
  const seen: RGBA[] = [];
  for (const c of list) if (!seen.some((s) => Math.hypot(s[0] - c[0], s[1] - c[1], s[2] - c[2]) < 10 && Math.abs(s[3] - c[3]) < 0.08)) seen.push(c);
  return seen.length;
}

const EMOJI = /\p{Extended_Pictographic}/gu;
const PLAIN = /[©®™↔-↪▶◀▪▫◻-◾]/gu;

export function measure(doc: Document): Measure {
  const win = doc.defaultView!;
  const colours: RGBA[] = [], sizes = new Set<string>(), fonts = new Set<string>(), gaps = new Set<number>(), corners = new Set<string>(), shadows = new Set<string>(), gradients = new Set<string>();
  let emoji = 0, faint = 0;
  /** The flat colour behind an element, or null when it's a picture or gradient we can't judge. */
  const behind = (el: Element): RGBA | null => {
    const layers: RGBA[] = [];
    for (let e: Element | null = el; e; e = e.parentElement) {
      const s = win.getComputedStyle(e);
      if (s.backgroundImage !== "none") return null;
      const c = rgba(s.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] === 1) break; }
    }
    return layers.reduceRight<RGBA>((b, l) => over(l, b), [255, 255, 255, 1]);
  };
  for (const el of doc.body?.querySelectorAll("*") ?? []) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || /^(STYLE|SCRIPT|TITLE|META|LINK)$/i.test(el.tagName)) continue;
    const s = win.getComputedStyle(el);
    if (s.visibility === "hidden" || s.opacity === "0") continue;
    const add = (css: string) => { const c = rgba(css); if (c && c[3] > 0.02) colours.push(c); };
    add(s.backgroundColor);
    if (s.backgroundImage.includes("gradient(")) { gradients.add(s.backgroundImage); for (const c of s.backgroundImage.match(/rgba?\([^)]+\)/g) ?? []) add(c); }
    for (const side of ["Top", "Right", "Bottom", "Left"] as const) if (parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== "none") add(s[`border${side}Color`]);
    if (el.namespaceURI?.endsWith("svg")) { if (s.fill !== "none") add(s.fill); if (s.stroke !== "none") add(s.stroke); if (el.tagName.toLowerCase() !== "text") continue; }
    for (const p of ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginBottom", "rowGap", "columnGap"] as const) { const v = Math.round(parseFloat(s[p])); if (v > 0) gaps.add(v); }
    if (parseFloat(s.borderTopLeftRadius) > 0) corners.add(s.borderTopLeftRadius);
    if (s.boxShadow !== "none") shadows.add(s.boxShadow);
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? "").join("").trim();
    if (!own) continue;
    emoji += own.replace(PLAIN, "").match(EMOJI)?.length ?? 0;
    if (!own.replace(EMOJI, "").trim()) continue;
    add(s.color); sizes.add(s.fontSize); fonts.add(s.fontFamily.split(",")[0].replace(/["']/g, "").trim().toLowerCase());
    const c = rgba(s.color), back = behind(el), px = parseFloat(s.fontSize);
    if (c && back && contrast(c, back) < (px >= 24 || (px >= 18.6 && Number(s.fontWeight) >= 700) ? 3 : 4.5)) faint++;
  }
  return { colours: distinct(colours), gradients: gradients.size, sizes: sizes.size, fonts: fonts.size, gaps: gaps.size, corners: corners.size, shadows: shadows.size, emoji, faint };
}
