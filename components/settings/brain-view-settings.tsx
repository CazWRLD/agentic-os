"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Orbit, RotateCcw } from "lucide-react";
import { BRAIN_PREFS_EVENT, BRAIN_THEMES, DEFAULT_BRAIN_PREFS, loadBrainPrefs, saveBrainPrefs, type BrainPrefs } from "@/lib/brain-prefs";

/** Settings card for the Brain view's layout, effects and colour. Applies live; the Save bar keeps it. */
export function BrainViewSettings() {
  const [p, setP] = useState<BrainPrefs>(DEFAULT_BRAIN_PREFS);
  useEffect(() => {
    const load = () => setP(loadBrainPrefs());
    load();
    window.addEventListener(BRAIN_PREFS_EVENT, load);
    window.addEventListener("storage", load);
    return () => { window.removeEventListener(BRAIN_PREFS_EVENT, load); window.removeEventListener("storage", load); };
  }, []);
  // Build on what is stored now, not on this render's copy: a quick second change would undo the first.
  const set = (patch: Partial<BrainPrefs>) => saveBrainPrefs({ ...loadBrainPrefs(), ...patch });
  const accent = p.theme === "auto" ? "hsl(var(--accent-base))" : BRAIN_THEMES[p.theme].accent;

  return (
    <section id="brain-view" className="rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-5 md:col-span-2">
      <div className="flex items-center gap-2">
        <Orbit className="h-4 w-4 text-[hsl(var(--accent-base))]" />
        <h2 className="text-sm font-medium">Brain view</h2>
        <span className="text-xs text-[hsl(var(--fg-dim))]">· applies right away</span>
        <button type="button" onClick={() => set(DEFAULT_BRAIN_PREFS)}
          className="dense ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
          <RotateCcw className="h-3 w-3" /> Reset
        </button>
      </div>

      <div className="mt-4 grid gap-6 md:grid-cols-3">
        <div className="space-y-4">
          <p className="label-uppercase">Layout</p>
          {([["Spread", "repel", 10, 200], ["Link length", "linkLen", 10, 150]] as const).map(([label, k, lo, hi]) => (
            <label key={k} className="block">
              <span className="flex justify-between text-sm"><span>{label}</span><span className="font-mono text-xs text-[hsl(var(--fg-dim))]">{p[k]}</span></span>
              <input type="range" min={lo} max={hi} value={p[k]} onChange={(e) => set({ [k]: Number(e.target.value) } as Partial<BrainPrefs>)}
                style={{ accentColor: accent }} className="mt-1 w-full" />
            </label>
          ))}
        </div>

        <div className="space-y-2">
          <p className="label-uppercase">Effects</p>
          {([["particles", "Particle flow"], ["rotate", "Auto-rotate"], ["stars", "Starfield"]] as const).map(([k, label]) => (
            <button key={k} type="button" role="switch" aria-checked={p[k]} onClick={() => set({ [k]: !p[k] } as Partial<BrainPrefs>)}
              className="dense flex w-full items-center justify-between rounded-md px-1 py-1.5 text-sm">
              {label}
              <span className="relative h-5 w-9 rounded-full transition-colors" style={{ background: p[k] ? accent : "hsl(var(--border-strong))" }}>
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${p[k] ? "left-[18px]" : "left-0.5"}`} />
              </span>
            </button>
          ))}
        </div>

        <div className="space-y-2">
          <p className="label-uppercase">Colour</p>
          <div className="dense grid grid-cols-5 gap-1.5">
            <button type="button" onClick={() => set({ theme: "auto" })} title="Follow the model"
              className={`h-9 rounded-md border text-[10px] font-medium ${p.theme === "auto" ? "border-[hsl(var(--accent-base))] text-[hsl(var(--fg-primary))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-dim))]"}`}>
              Auto
            </button>
            {BRAIN_THEMES.map((t, i) => (
              <button key={t.name} type="button" onClick={() => set({ theme: i })} title={t.name} aria-label={`${t.name} theme`}
                className={`h-9 rounded-md ${p.theme === i ? "ring-2 ring-[hsl(var(--fg-primary))] ring-offset-2 ring-offset-[hsl(var(--bg-surface))]" : ""}`}
                style={{ background: `linear-gradient(135deg, #0b0f14 40%, ${t.accent} 41%)` }} />
            ))}
          </div>
          <p className="text-xs text-[hsl(var(--fg-dim))]">Auto changes colour with the model in use. The By type / Heatmap switch stays on the <Link href="/" className="underline underline-offset-2">Brain view</Link>.</p>
        </div>
      </div>
    </section>
  );
}
