/**
 * The Console's looks. Each id is a class next-themes puts on <html>; the token sets live in
 * app/globals.css. See DESIGN-REDESIGN.md.
 */
export const THEME_KEY = "aos.theme";
/** Where the light/dark choice lived before themes: a Light user stays on Light. */
export const LEGACY_THEME_KEY = "agentic-os-theme-v2";
export const DEFAULT_THEME = "glass";

export type ThemeId = "glass" | "progray" | "phosphor" | "amber" | "mission" | "light";

export const THEMES: { id: ThemeId; label: string; note: string; swatch: [string, string] }[] = [
  { id: "glass", label: "Glass", note: "macOS-style glass over an oil painting", swatch: ["#2a2430", "#0a84ff"] },
  { id: "progray", label: "Pro Gray", note: "neutral charcoal, one blue accent", swatch: ["#212121", "#479ef5"] },
  { id: "phosphor", label: "Phosphor", note: "green terminal, VT323 + Space Mono", swatch: ["#050a07", "#2bff7f"] },
  { id: "amber", label: "Amber", note: "the same terminal in amber", swatch: ["#0a0704", "#ffb11f"] },
  { id: "mission", label: "Mission", note: "the earlier navy and violet look", swatch: ["#080b16", "#a385ff"] },
  { id: "light", label: "Light", note: "the earlier light look", swatch: ["#f8f9fc", "#5b3fe0"] },
];

export const THEME_IDS = THEMES.map((t) => t.id);

export function themeLabel(id: string | undefined): string {
  return THEMES.find((t) => t.id === id)?.label ?? (id === "dark" ? "Mission" : "Glass");
}

/** The next look in the list, for the one-button switcher. */
export function nextTheme(id: string | undefined): ThemeId {
  const i = THEME_IDS.indexOf((id === "dark" ? "mission" : id) as ThemeId);
  return THEME_IDS[(i + 1) % THEME_IDS.length];
}
