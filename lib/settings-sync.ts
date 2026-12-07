/** Browser side of the saved settings: read what is in use now, and put a saved copy back. */
import { loadAutocorrectPrefs, saveAutocorrectPrefs, AUTOCORRECT_PREFS_EVENT, type AutocorrectMode } from "./autocorrect/prefs";
import { BRAIN_PREFS_EVENT, loadBrainPrefs, saveBrainPrefs, type BrainPrefs } from "./brain-prefs";
import { SEARCH_ENGINE_EVENT, loadSearchEngine, saveSearchEngine, type SearchEngineId } from "./search-engine";

export type SavedSettings = {
  brain: BrainPrefs;
  autocorrect: { mode: AutocorrectMode; learned: string[] };
  search_engine: SearchEngineId;
};

export const SETTINGS_EVENTS = [BRAIN_PREFS_EVENT, AUTOCORRECT_PREFS_EVENT, SEARCH_ENGINE_EVENT, "storage"];

export function currentSettings(): SavedSettings {
  const { repel, linkLen, particles, rotate, stars, theme } = loadBrainPrefs();
  const { mode, learned } = loadAutocorrectPrefs();
  return {
    brain: { repel, linkLen, particles, rotate, stars, theme },
    autocorrect: { mode, learned: [...learned].sort() },
    search_engine: loadSearchEngine(),
  };
}

export function sameSettings(a: SavedSettings, b: SavedSettings): boolean {
  return (Object.keys(a.brain) as (keyof BrainPrefs)[]).every((k) => a.brain[k] === b.brain[k])
    && a.autocorrect.mode === b.autocorrect.mode
    && a.autocorrect.learned.join("\n") === b.autocorrect.learned.join("\n")
    && a.search_engine === b.search_engine;
}

/** Put a saved copy in use. keepWords also keeps words autocorrect learned in this browser since the save. */
export function applySettings(s: SavedSettings, keepWords: boolean): void {
  const now = currentSettings();
  const learned = keepWords ? [...new Set([...s.autocorrect.learned, ...now.autocorrect.learned])].sort() : s.autocorrect.learned;
  const next = { ...s, autocorrect: { mode: s.autocorrect.mode, learned } };
  if (sameSettings(now, next)) return;
  saveBrainPrefs(next.brain);
  saveAutocorrectPrefs({ ...loadAutocorrectPrefs(), ...next.autocorrect });
  saveSearchEngine(next.search_engine);
}
