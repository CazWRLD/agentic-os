"use client";

import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { SEARCH_ENGINES, SEARCH_ENGINE_EVENT, loadSearchEngine, saveSearchEngine, type SearchEngineId } from "@/lib/search-engine";

/** Settings card: where words typed in the browser bar search. Saved in this browser. */
export function SearchEngineSettings({ agent }: { agent: string }) {
  const [id, setId] = useState<SearchEngineId>("bing");
  useEffect(() => {
    const load = () => setId(loadSearchEngine());
    load();
    window.addEventListener(SEARCH_ENGINE_EVENT, load);
    window.addEventListener("storage", load);
    return () => { window.removeEventListener(SEARCH_ENGINE_EVENT, load); window.removeEventListener("storage", load); };
  }, []);
  const current = SEARCH_ENGINES.find((e) => e.id === id) ?? SEARCH_ENGINES[0];

  return (
    <section id="search-engine" className="rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-5 md:col-span-2">
      <div className="flex items-center gap-2">
        <Search className="h-4 w-4 text-[hsl(var(--accent-base))]" />
        <h2 className="text-sm font-medium">Browser search engine</h2>
        <span className="text-xs text-[hsl(var(--fg-dim))]">· where words typed in the browser bar go, saved in this browser</span>
      </div>
      <div className="mt-4 space-y-2">
        <div role="radiogroup" aria-label="Browser search engine" className="dense inline-flex flex-wrap rounded-lg border border-[hsl(var(--border-default))] p-0.5">
          {SEARCH_ENGINES.map((e) => (
            <button key={e.id} type="button" role="radio" aria-checked={id === e.id} onClick={() => saveSearchEngine(e.id)}
              className={`rounded-md px-3 py-1 text-sm ${id === e.id ? "bg-[hsl(var(--accent-base))] text-white" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"}`}>
              {e.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-[hsl(var(--fg-dim))]">{current.note}</p>
        <p className="text-xs text-[hsl(var(--fg-dim))]">
          Start with <code>?</code> or turn on the sparkle in the browser bar to ask {agent} instead: she answers in the chat with sources.
        </p>
      </div>
    </section>
  );
}
