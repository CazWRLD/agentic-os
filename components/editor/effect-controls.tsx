"use client";
import { useRef } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Diamond, Timer, X } from "lucide-react";
import type { Interp, Param, Sequence, Track, TrackItem } from "@/lib/editor/model";
import { BLEND_MODES, activeSequence, audioTracks, findItem } from "@/lib/editor/model";
import * as C from "@/lib/editor/commands";
import { EFFECTS, LUMETRI_BASIC, LUMETRI_VIGNETTE, type ParamDef, effectDef } from "@/lib/editor/effects";
import { isAnimated, keyAt, nextKey, prevKey } from "@/lib/editor/keyframes";
import { paramAt } from "@/lib/editor/render-plan";
import { type EditorStore, shown, useEd } from "./store";
import { type Ctx, normalizeGain } from "./actions";
import { TextBtn, cx } from "./ui";

const fmt = (v: number, step: number) => (step >= 1 ? String(Math.round(v)) : v.toFixed(step >= 0.1 ? 1 : 2));

/** Number you can drag left/right to change, or click to type (the usual "hot text" control). */
function HotNumber({ value, step, min, max, onPreview, onCommit, unit }: { value: number; step: number; min: number; max: number; unit?: string; onPreview: (v: number) => void; onCommit: (v: number) => void }) {
  const d = useRef<{ x: number; v: number; moved: boolean } | null>(null);
  const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v / step) * step));
  return (
    <span
      role="spinbutton" aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0}
      className="cursor-ew-resize select-none font-[family-name:var(--font-body)] text-[11px] text-[hsl(var(--accent-base))] underline decoration-dotted underline-offset-2"
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); d.current = { x: e.clientX, v: value, moved: false }; }}
      onPointerMove={(e) => {
        const s = d.current; if (!s) return;
        const dx = e.clientX - s.x;
        if (Math.abs(dx) > 2) s.moved = true;
        if (s.moved) onPreview(clamp(s.v + dx * step * (e.shiftKey ? 10 : 1)));
      }}
      onPointerUp={(e) => {
        const s = d.current; d.current = null; if (!s) return;
        if (s.moved) onCommit(clamp(s.v + (e.clientX - s.x) * step * (e.shiftKey ? 10 : 1)));
        else {
          const t = window.prompt("Value", fmt(value, step));
          if (t !== null && Number.isFinite(Number(t))) onCommit(clamp(Number(t)));
        }
      }}>
      {fmt(value, step)}{unit ?? ""}
    </span>
  );
}

type RowProps = { ctx: Ctx; item: TrackItem; path: string; label: string; def: Omit<ParamDef, "key" | "label">; seq: Sequence };

/** One animatable parameter: stopwatch, value, keyframe navigator, and its keyframes on the clip's mini lane. */
function ParamRow({ ctx, item, path, label, def, seq }: RowProps) {
  const s = ctx.store;
  const playhead = useEd(s, (x) => x.playhead);
  const pr = C.getParam(item, path) as Param | undefined;
  if (!pr) return null;
  const f = Math.max(item.start, Math.min(item.end - 1, playhead));
  const sf = C.srcFrameOf(item, f);
  const v = paramAt(item, pr, f);
  const anim = isAnimated(pr);
  const k = keyAt(pr, sf);
  const pk = prevKey(pr, sf), nk = nextKey(pr, sf);
  const len = item.end - item.start;
  const inClip = playhead >= item.start && playhead < item.end;
  const go = (kf: { f: number } | null) => { if (kf) s.set({ playhead: C.timelineFrameOf(item, kf.f), rate: 0 }); };
  void seq;
  return (
    <div className="group grid grid-cols-[minmax(150px,1fr)_minmax(90px,40%)] items-center border-b border-[hsl(var(--border-subtle))]">
      <div className="dense flex h-7 items-center gap-1 pl-5 pr-1">
        <button type="button" title={anim ? "Stop animating (removes keyframes)" : "Animate: add a keyframe at the playhead"} aria-pressed={anim}
          onClick={() => { if (anim && !window.confirm(`Delete all ${label} keyframes?`)) return; s.run(C.toggleAnimation(item.id, path, f)); }}
          className={cx("inline-flex h-5 min-h-0 w-5 items-center justify-center", anim ? "text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]")}>
          <Timer className="h-3.5 w-3.5" />
        </button>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[hsl(var(--fg-secondary))]" onDoubleClick={() => s.run(C.setParam(item.id, path, def.def, f))} title="Double-click to reset">{label}</span>
        <HotNumber value={v} step={def.step} min={def.min} max={def.max} unit={def.unit}
          onPreview={(nv) => s.preview(C.setParam(item.id, path, nv, f))} onCommit={(nv) => s.run(C.setParam(item.id, path, nv, f))} />
        {anim && (
          <span className="ml-1 inline-flex items-center">
            <button type="button" title="Previous keyframe" disabled={!pk} onClick={() => go(pk)} className="h-5 min-h-0 w-4 text-[hsl(var(--fg-dim))] disabled:opacity-30"><ChevronLeft className="h-3 w-3" /></button>
            <button type="button" title={k ? "Remove keyframe" : "Add keyframe"} disabled={!inClip}
              onClick={() => s.run(k ? C.removeKeyframe(item.id, path, f) : C.addKeyframe(item.id, path, f))}
              className={cx("h-5 min-h-0 w-4 disabled:opacity-30", k ? "text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))]")}><Diamond className={cx("h-3 w-3", k && "fill-current")} /></button>
            <button type="button" title="Next keyframe" disabled={!nk} onClick={() => go(nk)} className="h-5 min-h-0 w-4 text-[hsl(var(--fg-dim))] disabled:opacity-30"><ChevronRight className="h-3 w-3" /></button>
            {k && (
              <select aria-label="Keyframe interpolation" value={k.interp} onChange={(e) => s.run(C.setKeyframeInterp(item.id, path, f, e.target.value as Interp))}
                className="ml-1 h-5 min-h-0 rounded-[2px] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset))] text-[10px] text-[hsl(var(--fg-secondary))]">
                <option value="linear">Linear</option><option value="hold">Hold</option><option value="ease-in">Ease in</option><option value="ease-out">Ease out</option><option value="ease">Ease</option>
              </select>
            )}
          </span>
        )}
      </div>
      <div className="relative h-7 border-l border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset)/0.6)]"
        onPointerDown={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); s.set({ playhead: item.start + Math.round(((e.clientX - r.left) / r.width) * (len - 1)), rate: 0 }); }}>
        {(pr.keyframes ?? []).map((kf) => {
          const tf = C.timelineFrameOf(item, kf.f) - item.start;
          if (tf < 0 || tf >= len) return null;
          return <span key={kf.f} className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-[hsl(var(--accent-base))]" style={{ left: `${(tf / Math.max(1, len - 1)) * 100}%` }} />;
        })}
        {inClip && <span className="absolute inset-y-0 w-px bg-[hsl(var(--status-err))]" style={{ left: `${((playhead - item.start) / Math.max(1, len - 1)) * 100}%` }} />}
      </div>
    </div>
  );
}

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <details open className="border-b border-[hsl(var(--border-default))]">
      <summary className="dense flex h-7 cursor-pointer list-none items-center gap-1 bg-[hsl(var(--bg-elevated)/0.6)] px-1.5 text-[11px] text-[hsl(var(--fg-primary))]">
        <ChevronDown className="h-3 w-3 text-[hsl(var(--fg-dim))]" /><span className="flex-1 font-semibold">{title}</span>{right}
      </summary>
      {children}
    </details>
  );
}

function useSelected(store: EditorStore): { item: TrackItem; track: Track } | null {
  const p = useEd(store, shown);
  const sel = useEd(store, (x) => x.selection);
  const seq = activeSequence(p);
  for (const id of sel) { const h = findItem(seq, id); if (h && h.track.kind === "video") return h; }
  for (const id of sel) { const h = findItem(seq, id); if (h) return h; }
  return null;
}

export function EffectControls({ ctx }: { ctx: Ctx }) {
  const s = ctx.store;
  const tab = useEd(s, (x) => x.controlsTab);
  const h = useSelected(s);
  const p = useEd(s, shown);
  const seq = activeSequence(p);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="dense flex h-7 shrink-0 items-center gap-1 border-b border-[hsl(var(--border-default))] px-1.5">
        {(["clip", "color", "audio"] as const).map((t) => (
          <button key={t} type="button" onClick={() => s.set({ controlsTab: t })}
            className={cx("h-6 min-h-0 rounded-[var(--radius)] px-2 text-[11px] capitalize", tab === t ? "bg-[hsl(var(--accent-dim))] text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]")}>
            {t === "clip" ? "Clip" : t === "color" ? "Color" : "Audio mixer"}
          </button>
        ))}
        <span className="min-w-0 flex-1 truncate text-right text-[10px] text-[hsl(var(--fg-dim))]">{h ? `${h.track.name} · ${h.item.name}` : "No clip selected"}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === "audio" ? <Mixer ctx={ctx} seq={seq} item={h?.item ?? null} />
          : !h ? <p className="p-3 text-[11px] text-[hsl(var(--fg-dim))]">Select a clip in the Timeline to see its controls.</p>
          : tab === "color" ? <ColorTab ctx={ctx} item={h.item} track={h.track} seq={seq} />
          : <ClipTab ctx={ctx} item={h.item} track={h.track} seq={seq} />}
      </div>
    </div>
  );
}

function ClipTab({ ctx, item, track, seq }: { ctx: Ctx; item: TrackItem; track: Track; seq: Sequence }) {
  const s = ctx.store;
  const W = seq.width, H = seq.height;
  const row = (path: string, label: string, def: Omit<ParamDef, "key" | "label">) => <ParamRow key={path} ctx={ctx} item={item} path={path} label={label} def={def} seq={seq} />;
  return (
    <div>
      {track.kind === "video" && item.kind === "clip" && (
        <Section title="Motion">
          {row("motion.x", "Position X", { min: -W, max: W * 2, step: 1, def: W / 2 })}
          {row("motion.y", "Position Y", { min: -H, max: H * 2, step: 1, def: H / 2 })}
          {row("motion.scale", "Scale", { min: 0, max: 1000, step: 0.5, def: 100, unit: "%" })}
          {row("motion.rotation", "Rotation", { min: -3600, max: 3600, step: 0.5, def: 0, unit: "°" })}
          {row("motion.anchorX", "Anchor X", { min: -W, max: W * 2, step: 1, def: W / 2 })}
          {row("motion.anchorY", "Anchor Y", { min: -H, max: H * 2, step: 1, def: H / 2 })}
        </Section>
      )}
      {track.kind === "video" && (
        <Section title="Opacity">
          {row("opacity", "Opacity", { min: 0, max: 100, step: 0.5, def: 100, unit: "%" })}
          <div className="dense flex h-7 items-center gap-2 border-b border-[hsl(var(--border-subtle))] pl-11 pr-2 text-[11px] text-[hsl(var(--fg-secondary))]">
            Blend mode
            <select aria-label="Blend mode" value={item.opacity.blend} onChange={(e) => s.run(C.setBlend(item.id, e.target.value as (typeof BLEND_MODES)[number]))}
              className="h-5 min-h-0 rounded-[2px] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset))] text-[11px]">
              {BLEND_MODES.map((b) => <option key={b} value={b}>{b.replace("-", " ")}</option>)}
            </select>
          </div>
        </Section>
      )}
      {item.audio && (
        <Section title="Volume" right={<span className="text-[10px] text-[hsl(var(--fg-dim))]">gain {item.audio.gainDb >= 0 ? "+" : ""}{item.audio.gainDb} dB</span>}>
          {row("volume", "Level", { min: -60, max: 15, step: 0.1, def: 0, unit: " dB" })}
          {row("pan", "Pan", { min: -100, max: 100, step: 1, def: 0 })}
          <div className="dense flex h-8 items-center gap-2 pl-11 pr-2">
            <TextBtn onClick={() => { s.set({ selection: [item.id] }); const v = window.prompt("Clip gain (dB)", String(item.audio!.gainDb)); if (v !== null && Number.isFinite(Number(v))) s.run(C.setGain([item.id], Number(v))); }}>Gain… (G)</TextBtn>
            <TextBtn onClick={() => void normalizeGain(ctx, [item.id])}>Normalize peak to −1 dB</TextBtn>
          </div>
        </Section>
      )}
      {track.kind === "video" && item.effects.map((fx, k) => {
        const d = effectDef(fx.type);
        return (
          <Section key={fx.id} title={d.label} right={
            <span className="dense flex items-center gap-0.5" onClick={(e) => e.preventDefault()}>
              <input type="checkbox" aria-label={`${d.label} on`} checked={fx.enabled} onChange={() => s.run(C.toggleEffect(item.id, fx.id))} className="h-3 w-3 accent-[hsl(var(--accent-base))]" />
              <button type="button" title="Move up" disabled={k === 0} onClick={() => s.run(C.reorderEffect(item.id, fx.id, k - 1))} className="h-5 min-h-0 w-5 text-[hsl(var(--fg-dim))] disabled:opacity-30"><ChevronUp className="h-3 w-3" /></button>
              <button type="button" title="Move down" disabled={k === item.effects.length - 1} onClick={() => s.run(C.reorderEffect(item.id, fx.id, k + 1))} className="h-5 min-h-0 w-5 text-[hsl(var(--fg-dim))] disabled:opacity-30"><ChevronDown className="h-3 w-3" /></button>
              <button type="button" title="Remove effect" onClick={() => s.run(C.removeEffect(item.id, fx.id))} className="h-5 min-h-0 w-5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--status-err))]"><X className="h-3 w-3" /></button>
            </span>}>
            {d.params.length ? d.params.map((pd) => row(`fx:${fx.id}:${pd.key}`, pd.label, pd)) : <p className="py-1 pl-11 text-[10px] text-[hsl(var(--fg-dim))]">No settings.</p>}
          </Section>
        );
      })}
      {track.kind === "video" && (
        <div className="dense flex flex-wrap items-center gap-1 p-2">
          <span className="text-[10px] text-[hsl(var(--fg-dim))]">Add effect:</span>
          {EFFECTS.map((e) => <TextBtn key={e.type} onClick={() => s.run(C.addEffect(item.id, e.type))}>{e.label}</TextBtn>)}
        </div>
      )}
    </div>
  );
}

/** Basic correction + vignette sliders, in the familiar section order. Adds the Color effect on first touch. */
function ColorTab({ ctx, item, track, seq }: { ctx: Ctx; item: TrackItem; track: Track; seq: Sequence }) {
  const s = ctx.store;
  const playhead = useEd(s, (x) => x.playhead);
  if (track.kind !== "video") return <p className="p-3 text-[11px] text-[hsl(var(--fg-dim))]">Color works on video clips and adjustment layers.</p>;
  const fx = item.effects.find((e) => e.type === "lumetri-lite");
  const f = Math.max(item.start, Math.min(item.end - 1, playhead));
  const ensure = (): string | undefined => fx?.id ?? s.run(C.addEffect(item.id, "lumetri-lite"));
  void seq;
  const slider = (pd: ParamDef) => {
    const v = fx ? paramAt(item, fx.params[pd.key], f) : pd.def;
    return (
      <label key={pd.key} className="dense grid grid-cols-[90px_1fr_48px] items-center gap-2 px-3 py-0.5 text-[11px] text-[hsl(var(--fg-secondary))]" onDoubleClick={() => { const id = ensure(); if (id) s.run(C.setParam(item.id, `fx:${id}:${pd.key}`, pd.def, f)); }} title="Double-click to reset">
        {pd.label}
        <input type="range" min={pd.min} max={pd.max} step={pd.step} value={v} aria-label={pd.label}
          onChange={(e) => {
            const id = fx?.id;
            if (id) s.preview(C.setParam(item.id, `fx:${id}:${pd.key}`, Number(e.target.value), f));
            else { const nid = ensure(); if (nid) s.run(C.setParam(item.id, `fx:${nid}:${pd.key}`, Number(e.target.value), f)); }
          }}
          onPointerUp={(e) => { const id = fx?.id; if (id) s.run(C.setParam(item.id, `fx:${id}:${pd.key}`, Number((e.target as HTMLInputElement).value), f)); }}
          onKeyUp={(e) => { const id = fx?.id; if (id) s.run(C.setParam(item.id, `fx:${id}:${pd.key}`, Number((e.target as HTMLInputElement).value), f)); }}
          className="h-3 min-h-0 accent-[hsl(var(--accent-base))]" />
        <span className="text-right tabular-nums text-[hsl(var(--accent-base))]">{fmt(v, pd.step)}</span>
      </label>
    );
  };
  return (
    <div className="pb-2">
      {!fx && <p className="px-3 pt-2 text-[10px] text-[hsl(var(--fg-dim))]">Move any slider to add Color to this clip.</p>}
      <Section title="Basic correction · White balance">{LUMETRI_BASIC.slice(0, 2).map(slider)}</Section>
      <Section title="Basic correction · Tone">{[LUMETRI_BASIC[2], ...LUMETRI_BASIC.slice(3)].map(slider)}</Section>
      <Section title="Vignette">{LUMETRI_VIGNETTE.map(slider)}</Section>
    </div>
  );
}

/** Mini mixer: a fader, pan, mute and solo per audio track. */
function Mixer({ ctx, seq, item }: { ctx: Ctx; seq: Sequence; item: TrackItem | null }) {
  const s = ctx.store;
  return (
    <div className="flex h-full min-h-[180px] gap-2 overflow-x-auto p-2">
      {audioTracks(seq).map((t) => (
        <div key={t.id} className="dense flex w-16 shrink-0 flex-col items-center gap-1 rounded-[var(--radius)] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset)/0.5)] p-1">
          <span className="font-[family-name:var(--font-display)] text-[15px] text-[hsl(var(--fg-primary))]">{t.name}</span>
          <input type="range" aria-label={`${t.name} pan`} min={-100} max={100} step={1} value={t.pan ?? 0} title={`Pan ${t.pan ?? 0}`}
            onChange={(e) => s.preview(C.setTrackValue(t.id, "pan", Number(e.target.value)))} onPointerUp={(e) => s.run(C.setTrackValue(t.id, "pan", Number((e.target as HTMLInputElement).value)))}
            onDoubleClick={() => s.run(C.setTrackValue(t.id, "pan", 0))} className="h-3 min-h-0 w-14 accent-[hsl(var(--accent-base))]" />
          <input type="range" aria-label={`${t.name} volume`} min={-60} max={12} step={0.5} value={t.volumeDb ?? 0}
            onChange={(e) => s.preview(C.setTrackValue(t.id, "volumeDb", Number(e.target.value)))} onPointerUp={(e) => s.run(C.setTrackValue(t.id, "volumeDb", Number((e.target as HTMLInputElement).value)))}
            onDoubleClick={() => s.run(C.setTrackValue(t.id, "volumeDb", 0))}
            className="min-h-0 flex-1 accent-[hsl(var(--accent-base))] [writing-mode:vertical-lr] [direction:rtl]" style={{ minHeight: 90 }} />
          <span className="text-[10px] tabular-nums text-[hsl(var(--accent-base))]">{(t.volumeDb ?? 0).toFixed(1)}</span>
          <div className="flex gap-1">
            <button type="button" aria-pressed={!!t.muted} onClick={() => s.run(C.setTrackFlag(t.id, "muted"))} className={cx("h-5 min-h-0 w-5 rounded-[2px] border text-[10px]", t.muted ? "border-[hsl(var(--status-warn))] text-[hsl(var(--status-warn))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-dim))]")}>M</button>
            <button type="button" aria-pressed={!!t.solo} onClick={() => s.run(C.setTrackFlag(t.id, "solo"))} className={cx("h-5 min-h-0 w-5 rounded-[2px] border text-[10px]", t.solo ? "border-[hsl(var(--status-ok))] text-[hsl(var(--status-ok))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-dim))]")}>S</button>
          </div>
        </div>
      ))}
      {item?.audio && (
        <div className="dense ml-2 flex flex-col gap-1 text-[11px] text-[hsl(var(--fg-secondary))]">
          <span>Clip: {item.name}</span>
          <span>Gain {item.audio.gainDb} dB</span>
          <TextBtn onClick={() => void normalizeGain(ctx, [item.id])}>Normalize peak to −1 dB</TextBtn>
        </div>
      )}
    </div>
  );
}
