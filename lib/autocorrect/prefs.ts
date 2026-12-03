/**
 * Autocorrect preferences and the words it has learned. Browser-only, kept in
 * localStorage; changes apply live through the "aos:autocorrect-prefs" window
 * event (same tab) and the storage event (other tabs).
 */

export type AutocorrectMode = "fix" | "suggest" | "off";

export type AutocorrectPrefs = {
  /** fix: correct clear typos as you type. suggest: only underline them. off: nothing. */
  mode: AutocorrectMode;
  /** Words never to correct. Lowercase. */
  learned: string[];
  /** Unknown words seen in sent messages, and how many times. Two sends teach a word. */
  seen: Record<string, number>;
};

export const DEFAULT_AUTOCORRECT_PREFS: AutocorrectPrefs = { mode: "fix", learned: [], seen: {} };

const KEY = "aos.autocorrect";
export const AUTOCORRECT_PREFS_EVENT = "aos:autocorrect-prefs";

export function loadAutocorrectPrefs(): AutocorrectPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<AutocorrectPrefs>;
    return { ...DEFAULT_AUTOCORRECT_PREFS, ...raw };
  } catch {
    return DEFAULT_AUTOCORRECT_PREFS;
  }
}

export function saveAutocorrectPrefs(p: AutocorrectPrefs): void {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* not remembered */ }
  window.dispatchEvent(new Event(AUTOCORRECT_PREFS_EVENT));
}

/** Never correct this word again. */
export function learnWord(word: string): void {
  const w = word.toLowerCase();
  const p = loadAutocorrectPrefs();
  if (p.learned.includes(w)) return;
  const seen = { ...p.seen };
  delete seen[w];
  saveAutocorrectPrefs({ ...p, learned: [...p.learned, w].sort(), seen });
}

export function forgetWord(word: string): void {
  const p = loadAutocorrectPrefs();
  saveAutocorrectPrefs({ ...p, learned: p.learned.filter((w) => w !== word.toLowerCase()) });
}

/** Count unknown words in a sent message; a word sent twice is learned. */
export function noteSent(words: string[]): void {
  if (!words.length) return;
  const p = loadAutocorrectPrefs();
  const seen = { ...p.seen };
  const learned = new Set(p.learned);
  for (const raw of new Set(words.map((w) => w.toLowerCase()))) {
    if (learned.has(raw)) continue;
    seen[raw] = (seen[raw] ?? 0) + 1;
    if (seen[raw] >= 2) { learned.add(raw); delete seen[raw]; }
  }
  // Keep the tally small: drop the oldest one-off words.
  const keys = Object.keys(seen);
  if (keys.length > 400) for (const k of keys.slice(0, keys.length - 400)) delete seen[k];
  saveAutocorrectPrefs({ ...p, learned: [...learned].sort(), seen });
}
