"use client";

import { useEffect, useState } from "react";
import { SpellCheck, X } from "lucide-react";
import {
  AUTOCORRECT_PREFS_EVENT, DEFAULT_AUTOCORRECT_PREFS, forgetWord, learnWord, loadAutocorrectPrefs, resetIgnored, saveAutocorrectPrefs,
  type AutocorrectMode, type AutocorrectPrefs,
} from "@/lib/autocorrect/prefs";

const MODES: { mode: AutocorrectMode; label: string; note: string }[] = [
  { mode: "fix", label: "Fix", note: "Clear typos are fixed when you hit space. Backspace right after puts your word back." },
  { mode: "suggest", label: "Suggest", note: "Nothing changes on its own. Likely typos get a dotted underline; Tab takes the fix." },
  { mode: "off", label: "Off", note: "No autocorrect anywhere in the Console." },
];

/** Settings card for autocorrect in the Console's text boxes. Applies live; the Save bar keeps it. */
export function AutocorrectSettings() {
  const [p, setP] = useState<AutocorrectPrefs>(DEFAULT_AUTOCORRECT_PREFS);
  const [word, setWord] = useState("");
  useEffect(() => {
    const load = () => setP(loadAutocorrectPrefs());
    load();
    window.addEventListener(AUTOCORRECT_PREFS_EVENT, load);
    window.addEventListener("storage", load);
    return () => { window.removeEventListener(AUTOCORRECT_PREFS_EVENT, load); window.removeEventListener("storage", load); };
  }, []);
  const add = () => {
    const w = word.trim().toLowerCase();
    if (/^[a-z']+$/.test(w)) learnWord(w);
    setWord("");
  };
  const current = MODES.find((m) => m.mode === p.mode) ?? MODES[0];

  return (
    <section id="autocorrect" className="rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-5 md:col-span-2">
      <div className="flex items-center gap-2">
        <SpellCheck className="h-4 w-4 text-[hsl(var(--accent-base))]" />
        <h2 className="text-sm font-medium">Autocorrect</h2>
        <span className="text-xs text-[hsl(var(--fg-dim))]">· every text box in the Console</span>
      </div>

      <div className="mt-4 grid gap-6 md:grid-cols-2">
        <div className="space-y-2">
          <p className="label-uppercase">Mode</p>
          <div role="radiogroup" aria-label="Autocorrect mode" className="dense inline-flex rounded-lg border border-[hsl(var(--border-default))] p-0.5">
            {MODES.map((m) => (
              <button key={m.mode} type="button" role="radio" aria-checked={p.mode === m.mode}
                onClick={() => saveAutocorrectPrefs({ ...loadAutocorrectPrefs(), mode: m.mode })}
                className={`rounded-md px-3 py-1 text-sm ${p.mode === m.mode ? "bg-[hsl(var(--accent-base))] text-white" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"}`}>
                {m.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-[hsl(var(--fg-dim))]">{current.note}</p>
          <p className="text-xs text-[hsl(var(--fg-dim))]">
            Left alone: code in backticks, commands, links, file paths, ALL-CAPS, names mid-sentence, and search or URL boxes.
          </p>
          <p className="text-xs text-[hsl(var(--fg-dim))]">
            In Chat, the message box also underlines <span style={{ color: "rgb(248 113 113)" }}>spelling</span>,{" "}
            <span style={{ color: "rgb(96 165 250)" }}>grammar</span> and <span style={{ color: "rgb(192 132 252)" }}>clarity</span>;
            hover or click one for the fix. After you dictate, the assistant cleans up misheard words and shows you what it changed.
          </p>
          {((p.ignored?.length ?? 0) > 0 || (p.offRules?.length ?? 0) > 0) && (
            <p className="text-xs text-[hsl(var(--fg-dim))]">
              {p.ignored?.length ?? 0} ignored suggestion{p.ignored?.length === 1 ? "" : "s"}, {p.offRules?.length ?? 0} check{p.offRules?.length === 1 ? "" : "s"} turned off.{" "}
              <button type="button" onClick={resetIgnored} className="text-[hsl(var(--accent-base))] hover:underline">Bring them back</button>
            </p>
          )}
        </div>

        <div className="space-y-2">
          <p className="label-uppercase">Your words</p>
          <p className="text-xs text-[hsl(var(--fg-dim))]">
            Never corrected. A word joins this list when you undo a fix on it, or after you send it twice.
          </p>
          <form onSubmit={(e) => { e.preventDefault(); add(); }} className="flex gap-1.5">
            <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="Add a word" aria-label="Add a word autocorrect should keep"
              data-autocorrect="off" spellCheck={false}
              className="h-8 flex-1 rounded-md border border-[hsl(var(--border-default))] bg-transparent px-2 text-sm outline-none focus:border-[hsl(var(--accent-base))]" />
            <button type="submit" disabled={!word.trim()} className="dense rounded-md border border-[hsl(var(--border-default))] px-3 text-sm disabled:opacity-40">Add</button>
          </form>
          {p.learned.length ? (
            <ul className="dense flex max-h-32 flex-wrap gap-1 overflow-y-auto">
              {p.learned.map((w) => (
                <li key={w} className="flex items-center gap-1 rounded-full border border-[hsl(var(--border-default))] py-0.5 pl-2 pr-1 text-xs">
                  {w}
                  <button type="button" onClick={() => forgetWord(w)} title={`Let autocorrect fix "${w}" again`} aria-label={`Remove ${w}`}
                    className="rounded-full p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs italic text-[hsl(var(--fg-dim))]">None yet.</p>
          )}
        </div>
      </div>
    </section>
  );
}
