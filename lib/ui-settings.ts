/**
 * Console settings that must survive restarts, rebuilds and a new browser window.
 *
 * Each one is still read and written in localStorage by its own component (so changes
 * apply right away), but localStorage belongs to one browser profile and one address:
 * a different Edge profile, a cleared cache, or the app opening on another port starts
 * from the defaults again, which looks like settings "switching back".
 *
 * So these keys are also kept on disk (~/.hermes/agentic-os/ui-settings.json) by
 * /api/ui-settings. <SettingsSync> copies the saved values into each window when it
 * opens, and saves any change a moment after it's made. Settings > Save saves now.
 */

export const SYNCED_KEYS = [
  "aos.theme", // look: glass / progray / phosphor / amber / mission / light
  "agentic-os-theme-v2", // the old light / dark choice (read once, to keep Light users on Light)
  "aos.brain.prefs", // Brain view: spread, link length, effects, colour
  "aos.autocorrect", // autocorrect mode and your words
  "darkhorses-search-engine", // browser bar search engine
  "darkhorses.browser.share", // watch-along: Celeste sees this / Private
  "nav-collapsed", "nav-pins", "nav-folded", // sidebar
  "brain-filter-open",
  "aos.voice.enabled", "aos.voice.handsFree", "aos.chat.speak", "aos.chat.talk", // voice
  "aos.learn.watch", // watch pace, read aloud
  "aos.chat.panel", // chat panel width, threads list shown
  "aos.sessions.dir",
] as const;

export const SYNCED = new Set<string>(SYNCED_KEYS);

/** Fired on window with detail { state: "saving" | "saved" | "error", at?: number }. */
export const UI_SETTINGS_EVENT = "aos:ui-settings";

export type UiSettingsStatus = { state: "idle" | "saving" | "saved" | "error"; at?: number; error?: string };
