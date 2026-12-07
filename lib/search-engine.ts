/**
 * The OS browser's search engine: where words typed in the browser bar go.
 * Picked in Settings, kept in this browser and, once saved there, on disk (lib/saved-settings.ts). Bing (Edge's own engine) is the default.
 */
export type SearchEngineId = "bing" | "google" | "duckduckgo" | "brave" | "wikipedia";

export const SEARCH_ENGINES: { id: SearchEngineId; label: string; note: string; prefix: string }[] = [
  { id: "bing", label: "Bing", note: "Edge's own search engine.", prefix: "https://www.bing.com/search?q=" },
  { id: "google", label: "Google", note: "The most widely used search engine.", prefix: "https://www.google.com/search?q=" },
  { id: "duckduckgo", label: "DuckDuckGo", note: "No tracking or search history kept.", prefix: "https://duckduckgo.com/?q=" },
  { id: "brave", label: "Brave", note: "Its own independent index, no tracking.", prefix: "https://search.brave.com/search?q=" },
  { id: "wikipedia", label: "Wikipedia", note: "Jumps straight to the article when the topic matches one.", prefix: "https://en.wikipedia.org/w/index.php?search=" },
];

const KEY = "darkhorses-search-engine";
export const SEARCH_ENGINE_EVENT = "darkhorses-search-engine";

export function loadSearchEngine(): SearchEngineId {
  try {
    const v = window.localStorage.getItem(KEY);
    if (SEARCH_ENGINES.some((e) => e.id === v)) return v as SearchEngineId;
  } catch { /* storage off */ }
  return "bing";
}

export function saveSearchEngine(id: SearchEngineId) {
  try { window.localStorage.setItem(KEY, id); } catch { /* storage off */ }
  window.dispatchEvent(new Event(SEARCH_ENGINE_EVENT));
}

/** The results page for words typed in the browser bar, on the picked engine. */
export function searchUrl(words: string): string {
  const engine = typeof window === "undefined" ? SEARCH_ENGINES[0] : (SEARCH_ENGINES.find((e) => e.id === loadSearchEngine()) ?? SEARCH_ENGINES[0]);
  return engine.prefix + encodeURIComponent(words);
}

/** A results page the bar made up from typed words (any engine): not worth suggesting later. */
export function isSearchUrl(url: string): boolean {
  return SEARCH_ENGINES.some((e) => url.startsWith(e.prefix));
}
