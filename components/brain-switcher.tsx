"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";

/**
 * The model pill under Celeste's ring (Brain view, orb card): click it to pick the brain she
 * thinks with. Picking one sets the Hermes profile's global model (PATCH /api/brains), so the next
 * message anywhere runs on it. Local models are only used when picked here; nothing falls back to them.
 */
type Brain = { id: string; label: string; local?: boolean; status?: "loaded" | "loading" | "cold"; unavailable?: string };

export function BrainSwitcher({ token, label, className, style, mono, accent, up = false }: {
  token: string;
  /** What the pill says: the model actually answering (it can differ from the pick while a fallback covers). */
  label: string;
  className: string;
  style?: React.CSSProperties;
  mono: string;
  accent: string;
  /** Open the menu above the pill instead of below it. */
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [brains, setBrains] = useState<Brain[]>([]);
  const [active, setActive] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const auth = { authorization: `Bearer ${token}` };

  const load = useCallback(async () => {
    const r = await fetch("/api/brains", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" }).catch(() => null);
    if (!r?.ok) { setError("Couldn't load the models."); return; }
    const d = (await r.json()) as { brains: Brain[]; active: string };
    setBrains(d.brains);
    setActive(d.active);
    setError(null);
  }, [token]);

  useEffect(() => { if (open) void load(); }, [open, load]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);

  const pick = async (id: string) => {
    if (busy || id === active) { setOpen(false); return; }
    setBusy(id);
    try {
      const r = await fetch("/api/brains", {
        method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ brain: id }),
      });
      const d = (await r.json().catch(() => ({}))) as { active?: string; error?: string };
      if (!r.ok || d.error) throw new Error(d.error ?? `Couldn't switch (${r.status}).`);
      setActive(d.active ?? id);
      setOpen(false);
      window.dispatchEvent(new CustomEvent("aos:brain", { detail: d.active ?? id }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div ref={box} className="relative inline-flex">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}
        title="Switch the model Celeste thinks with" className={`${className} cursor-pointer hover:brightness-150`} style={style}>
        {label} <span className="opacity-60">▾</span>
      </button>
      {open && (
        <div role="listbox" aria-label="Models"
          className={`absolute left-1/2 z-50 w-[260px] -translate-x-1/2 overflow-hidden rounded-lg border border-white/10 bg-[#0b0f14] py-1 text-left shadow-xl ${up ? "bottom-full mb-1.5" : "top-full mt-1.5"}`}>
          <div className={`${mono} px-3 pb-1 pt-1.5 text-[9px] uppercase tracking-[0.18em] text-white/35`}>Model</div>
          {!brains.length && !error && <div className="px-3 py-2 text-[11px] text-white/40">Loading…</div>}
          {brains.map((b) => {
            const on = b.id === active;
            const note = busy === b.id ? "switching…"
              : b.unavailable ? b.unavailable
              : b.local ? (b.status === "loaded" ? "local · ready" : b.status === "loading" ? "local · loading" : "local · loads when picked (a few minutes)")
              : undefined;
            return (
              <button key={b.id} type="button" role="option" aria-selected={on} disabled={!!busy} onClick={() => void pick(b.id)}
                className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-white/[0.06] disabled:opacity-60">
                <span className="mt-[2px] w-3 shrink-0">{on && <Check className="h-3 w-3" style={{ color: accent }} />}</span>
                <span className="min-w-0">
                  <span className={`block text-[12px] ${on ? "text-white" : "text-white/80"}`}>{b.label}</span>
                  {note && <span className={`block text-[10px] ${b.unavailable ? "text-amber-300/70" : "text-white/40"}`}>{note}</span>}
                </span>
              </button>
            );
          })}
          {error && <div className="px-3 py-1.5 text-[10px] text-red-300/80">{error}</div>}
        </div>
      )}
    </div>
  );
}
