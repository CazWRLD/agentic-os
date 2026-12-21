"use client";
import type { ReactNode } from "react";
import { useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import type { Rate } from "@/lib/editor/model";
import { framesToTC, tcToFrames } from "@/lib/editor/timecode";
import { type EditorStore, type PanelId, useEd } from "./store";

/** Canvas colour from a theme token. Some themes (Glass) put an alpha in the token itself ("250 20% 3%/0.28"), so multiply it in. */
export function tokenColor(cs: CSSStyleDeclaration, name: string, a = 1): string {
  const raw = cs.getPropertyValue(name).trim();
  if (!raw) return `rgba(128,128,128,${a})`;
  const [c, al] = raw.split("/");
  const base = al !== undefined ? Number(al.trim()) : 1;
  return `hsl(${c.trim()} / ${(Number.isFinite(base) ? base : 1) * a})`;
}

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** A docked panel: tab strip header + body. The focused panel gets the accent border and glow. */
export function Panel({ store, id, tabs, active, onTab, right, children, className, bodyClass }: {
  store: EditorStore; id: PanelId; tabs: { id: string; label: string; panel?: PanelId }[]; active?: string; onTab?: (id: string) => void;
  right?: ReactNode; children: ReactNode; className?: string; bodyClass?: string;
}) {
  const focus = useEd(store, (s) => s.focus);
  const maximized = useEd(store, (s) => s.maximized);
  const tabPanels = tabs.map((t) => t.panel ?? id);
  const focused = tabPanels.includes(focus);
  return (
    <section
      data-panel={id}
      onPointerDownCapture={() => { const p = tabs.find((t) => t.id === active)?.panel ?? id; if (store.state.focus !== p) store.set({ focus: p }); }}
      className={cx("ed-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius)] border bg-[hsl(var(--bg-surface))]",
        focused ? "border-[hsl(var(--accent-base))] shadow-[0_0_0_1px_hsl(var(--accent-base)/0.35),0_0_12px_hsl(var(--accent-base)/0.18)]" : "border-[hsl(var(--border-default))]", className)}
    >
      <header className="dense flex h-7 shrink-0 items-center gap-1 border-b border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] pl-1 pr-1">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
          {tabs.map((t) => (
            <button key={t.id} type="button" onClick={() => { onTab?.(t.id); store.set({ focus: t.panel ?? id }); }}
              className={cx("ed-tab h-6 min-h-0 truncate rounded-[var(--radius)] px-2 font-[family-name:var(--font-display)] text-[15px] uppercase leading-none tracking-wide",
                (active ?? tabs[0].id) === t.id ? "text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]")}>
              {t.label}
            </button>
          ))}
        </div>
        {right}
        <button type="button" title="Maximize (`)" aria-label="Maximize panel" onClick={() => store.set({ maximized: maximized ? null : (tabs.find((t) => t.id === active)?.panel ?? id) })}
          className="h-6 min-h-0 w-6 rounded-[var(--radius)] p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
          {maximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
      </header>
      <div className={cx("relative min-h-0 flex-1", bodyClass)}>{children}</div>
    </section>
  );
}

/** VT323 timecode. Ctrl+click toggles timecode / frame count; click to type a new time. */
export function Timecode({ store, frames, rate, onSet, className, title }: { store: EditorStore; frames: number; rate: Rate; onSet?: (f: number) => void; className?: string; title?: string }) {
  const asFrames = useEd(store, (s) => s.timecodeFrames);
  const [edit, setEdit] = useState<string | null>(null);
  const text = asFrames ? String(frames) : framesToTC(frames, rate);
  if (edit !== null) {
    return (
      <input autoFocus value={edit} onChange={(e) => setEdit(e.target.value)} aria-label="Go to time"
        onBlur={() => setEdit(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const v = edit.trim();
            let f = v.startsWith("+") || v.startsWith("-") ? frames + (tcToFrames(v.slice(1), rate) ?? 0) * (v.startsWith("-") ? -1 : 1) : tcToFrames(v, rate);
            if (f !== null && onSet) { f = Math.max(0, f); onSet(f); }
            setEdit(null);
          } else if (e.key === "Escape") setEdit(null);
          e.stopPropagation();
        }}
        className={cx("w-[7.5em] rounded-[var(--radius)] border border-[hsl(var(--accent-base))] bg-[hsl(var(--bg-inset))] px-1 font-[family-name:var(--font-display)] text-[18px] leading-none text-[hsl(var(--accent-base))] outline-none", className)} />
    );
  }
  return (
    <button type="button" title={title ?? "Click to type a time · Ctrl+click: timecode / frames"}
      onClick={(e) => { if (e.ctrlKey || e.metaKey) store.set({ timecodeFrames: !asFrames }); else if (onSet) setEdit(text); }}
      className={cx("min-h-0 font-[family-name:var(--font-display)] text-[18px] leading-none tabular-nums text-[hsl(var(--accent-base))]", className)}>
      {text}
    </button>
  );
}

export function IconBtn({ title, onClick, children, active, disabled, className }: { title: string; onClick?: () => void; children: ReactNode; active?: boolean; disabled?: boolean; className?: string }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled}
      className={cx("inline-flex h-7 min-h-0 w-7 items-center justify-center rounded-[var(--radius)] border text-[hsl(var(--fg-secondary))] disabled:opacity-40",
        active ? "border-[hsl(var(--accent-base))] bg-[hsl(var(--accent-dim))] text-[hsl(var(--accent-base))]" : "border-transparent hover:border-[hsl(var(--border-strong))] hover:text-[hsl(var(--fg-primary))]", className)}>
      {children}
    </button>
  );
}

export function TextBtn({ children, onClick, title, primary, disabled, className }: { children: ReactNode; onClick?: () => void; title?: string; primary?: boolean; disabled?: boolean; className?: string }) {
  return (
    <button type="button" title={title} onClick={onClick} disabled={disabled}
      className={cx("inline-flex h-7 min-h-0 items-center gap-1 rounded-[var(--radius)] border px-2 text-[11px] disabled:opacity-40",
        primary ? "border-[hsl(var(--accent-base))] bg-[hsl(var(--accent-base))] text-[hsl(var(--on-accent))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))] hover:border-[hsl(var(--border-strong))] hover:text-[hsl(var(--fg-primary))]", className)}>
      {children}
    </button>
  );
}

/* Our own 14px glyphs for the trim tools (bracket shapes), drawn for Dark Horse. */
const G = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden>{children}</svg>
);
export const RippleGlyph = () => <G><path d="M6 3H4v10h2" /><path d="M9 8h5M12 6l2 2-2 2" /></G>;
export const RollGlyph = () => <G><path d="M6 3H4v10h2M10 3h2v10h-2" /><path d="M2 8h1M13 8h1" /></G>;
export const SlipGlyph = () => <G><path d="M4 3v10M12 3v10" /><path d="M6 8h4M7 6.5L5.5 8 7 9.5M9 6.5l1.5 1.5L9 9.5" /></G>;
export const SlideGlyph = () => <G><path d="M2 4v8M14 4v8" /><rect x="5" y="5" width="6" height="6" /></G>;
export const TrackSelGlyph = () => <G><path d="M3 4h6M3 8h10M3 12h6" /><path d="M11 2l3 2-3 2" /></G>;
