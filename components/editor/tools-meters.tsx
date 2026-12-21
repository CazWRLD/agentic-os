"use client";
import { useEffect, useRef } from "react";
import { Hand, MousePointer2, Scissors, ZoomIn } from "lucide-react";
import type { ReactNode } from "react";
import { type EditorStore, type ToolId, useEd } from "./store";
import type { Player } from "./player";
import { IconBtn, tokenColor, RippleGlyph, RollGlyph, SlideGlyph, SlipGlyph, TrackSelGlyph } from "./ui";

export const TOOLS: { id: ToolId; key: string; label: string; icon: ReactNode }[] = [
  { id: "select", key: "V", label: "Selection", icon: <MousePointer2 className="h-4 w-4" /> },
  { id: "track", key: "A", label: "Track select forward", icon: <TrackSelGlyph /> },
  { id: "ripple", key: "B", label: "Ripple edit", icon: <RippleGlyph /> },
  { id: "roll", key: "N", label: "Rolling edit", icon: <RollGlyph /> },
  { id: "razor", key: "C", label: "Razor", icon: <Scissors className="h-4 w-4" /> },
  { id: "slip", key: "Y", label: "Slip", icon: <SlipGlyph /> },
  { id: "slide", key: "U", label: "Slide", icon: <SlideGlyph /> },
  { id: "hand", key: "H", label: "Hand", icon: <Hand className="h-4 w-4" /> },
  { id: "zoom", key: "Z", label: "Zoom", icon: <ZoomIn className="h-4 w-4" /> },
];

/** Slim vertical tool strip between the Project panel and the Timeline. */
export function ToolStrip({ store }: { store: EditorStore }) {
  const tool = useEd(store, (s) => s.tool);
  return (
    <div data-panel="tools" className="dense flex w-9 shrink-0 flex-col items-center gap-1 rounded-[var(--radius)] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] py-1.5" aria-label="Tools">
      {TOOLS.map((t) => (
        <IconBtn key={t.id} title={`${t.label} (${t.key})`} active={tool === t.id} onClick={() => store.set({ tool: t.id })}>{t.icon}</IconBtn>
      ))}
    </div>
  );
}

/** Stereo peak meters for the program mix, far right of the timeline row. Peak hold 1 s, clip light above −0.1 dBFS. */
export function Meters({ store, player }: { store: EditorStore; player: Player }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const playing = useEd(store, (s) => s.rate !== 0);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    let raf = 0;
    const hold = [-Infinity, -Infinity], holdAt = [0, 0], lvl = [-60, -60], clipAt = [0, 0];
    const css = getComputedStyle(cv);
    const col = (v: string) => tokenColor(css, v);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth, h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const g = cv.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const now = performance.now();
      const lv = player.levels();
      const top = 14, bot = h - 4, span = bot - top;
      const y = (db: number) => top + span * Math.min(1, Math.max(0, -db / 60));
      g.font = "9px var(--font-body), monospace";
      g.fillStyle = col("--fg-dim");
      for (const db of [0, -6, -12, -18, -24, -36, -48]) { g.fillText(String(db), 0, y(db) + 3); }
      for (let c = 0; c < 2; c++) {
        const v = Number.isFinite(lv[c]) ? lv[c] : -60;
        lvl[c] = v > lvl[c] ? v : lvl[c] - 0.9; // fall-off
        if (v > hold[c] || now - holdAt[c] > 1000) { hold[c] = v; holdAt[c] = now; }
        if (v > -0.1) clipAt[c] = now;
        const x = 18 + c * 11;
        g.fillStyle = col("--bg-inset"); g.fillRect(x, top, 8, span);
        const yy = y(lvl[c]);
        const grad = g.createLinearGradient(0, bot, 0, top);
        grad.addColorStop(0, col("--status-ok")); grad.addColorStop(0.8, col("--status-ok")); grad.addColorStop(0.9, col("--status-warn")); grad.addColorStop(1, col("--status-err"));
        g.fillStyle = grad; g.fillRect(x, yy, 8, bot - yy);
        if (Number.isFinite(hold[c]) && hold[c] > -60) { g.fillStyle = col("--fg-primary"); g.fillRect(x, y(hold[c]), 8, 1); }
        g.fillStyle = now - clipAt[c] < 1500 ? col("--status-err") : col("--bg-elevated");
        g.fillRect(x, 3, 8, 7);
      }
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [player]);
  return (
    <div data-panel="meters" className="flex w-12 shrink-0 flex-col rounded-[var(--radius)] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))]" title={playing ? "Program mix (peak, dBFS)" : "Meters show the program mix while it plays"}>
      <div className="h-7 shrink-0 border-b border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] text-center font-[family-name:var(--font-display)] text-[13px] leading-7 text-[hsl(var(--fg-dim))]">dB</div>
      <canvas ref={ref} className="min-h-0 w-full flex-1" aria-label="Audio meters" />
    </div>
  );
}
