/**
 * Brain view display preferences: set once on the Settings page, read by the
 * Brain view. Browser-only, kept in localStorage; changes apply live through
 * the "aos:brain-prefs" window event (same tab) and the storage event (others).
 */

export const BRAIN_THEMES = [
  { name: "Emerald", accent: "#34d399", glow: "rgba(52,211,153,0.35)" },
  { name: "Violet", accent: "#a78bfa", glow: "rgba(167,139,250,0.35)" },
  { name: "Lime", accent: "#84cc16", glow: "rgba(132,204,22,0.35)" },
  { name: "Cyan", accent: "#38bdf8", glow: "rgba(56,189,248,0.35)" },
];

export type BrainPrefs = {
  repel: number;
  linkLen: number;
  particles: boolean;
  rotate: boolean;
  stars: boolean;
  /** Index into BRAIN_THEMES, or "auto" to follow the model family. */
  theme: number | "auto";
};

export const DEFAULT_BRAIN_PREFS: BrainPrefs = {
  repel: 60, linkLen: 40, particles: true, rotate: true, stars: true, theme: "auto",
};

const KEY = "aos.brain.prefs";
export const BRAIN_PREFS_EVENT = "aos:brain-prefs";

export function loadBrainPrefs(): BrainPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<BrainPrefs>;
    return { ...DEFAULT_BRAIN_PREFS, ...raw };
  } catch {
    return DEFAULT_BRAIN_PREFS;
  }
}

export function saveBrainPrefs(p: BrainPrefs): void {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* not remembered */ }
  window.dispatchEvent(new Event(BRAIN_PREFS_EVENT));
}
