"use client";
import { useEffect, useRef } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Braces, ChevronFirst, ChevronLast, Film, Music, Pause, Play, StepBack, StepForward } from "lucide-react";
import type { Marker } from "@/lib/editor/model";
import { activeSequence, fpsOf, mediaLengthIn, sequenceEnd } from "@/lib/editor/model";
import { useEd } from "./store";
import type { Player } from "./player";
import { type Ctx, placeFromSource, runAction, sourceMedia } from "./actions";
import { IconBtn, Timecode, cx } from "./ui";

/** Monitor time ruler: In/Out shading, markers, playhead; click or drag to scrub. */
function ScrubBar({ length, frame, onSeek, inP, outP, markers }: { length: number; frame: number; onSeek: (f: number) => void; inP?: number; outP?: number; markers?: Marker[] }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const L = Math.max(1, length);
  const pct = (f: number) => `${(Math.max(0, Math.min(L, f)) / L) * 100}%`;
  const at = (x: number) => { const r = ref.current!.getBoundingClientRect(); return Math.round(Math.max(0, Math.min(1, (x - r.left) / r.width)) * (L - 1)); };
  return (
    <div ref={ref} role="slider" aria-label="Scrub" aria-valuemin={0} aria-valuemax={L - 1} aria-valuenow={frame} tabIndex={-1}
      className="relative h-4 shrink-0 cursor-pointer border-y border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset))]"
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); onSeek(at(e.clientX)); }}
      onPointerMove={(e) => { if (e.buttons & 1) onSeek(at(e.clientX)); }}>
      {(inP !== undefined || outP !== undefined) && (
        <div className="absolute inset-y-0 bg-[hsl(var(--accent-base)/0.18)]" style={{ left: pct(inP ?? 0), right: `calc(100% - ${pct((outP ?? L - 1) + 1)})` }} />
      )}
      {markers?.map((m) => <div key={m.id} className="absolute top-0 h-1.5 w-1.5 -translate-x-1/2 rotate-45 bg-[hsl(var(--status-ok))]" style={{ left: pct(m.f) }} />)}
      <div className="absolute inset-y-[-2px] w-px bg-[hsl(var(--status-err))]" style={{ left: pct(frame) }} />
    </div>
  );
}

function TransportRow({ ctx, target }: { ctx: Ctx; target: "source" | "program" }) {
  const s = ctx.store;
  const playing = useEd(s, (x) => (target === "source" ? x.sourceRate !== 0 : x.rate !== 0));
  const act = (a: string) => { s.set({ focus: target }); runAction(ctx, a); };
  return (
    <div className="dense flex items-center justify-center gap-0.5">
      <IconBtn title="Mark In (I)" onClick={() => act("markIn")}><span className="font-[family-name:var(--font-display)] text-[16px]">{"{"}</span></IconBtn>
      <IconBtn title="Mark Out (O)" onClick={() => act("markOut")}><span className="font-[family-name:var(--font-display)] text-[16px]">{"}"}</span></IconBtn>
      <IconBtn title="Go to In (Shift+I)" onClick={() => act("goIn")}><ChevronFirst className="h-4 w-4" /></IconBtn>
      <IconBtn title="Step back 1 frame (←)" onClick={() => act("step-1")}><StepBack className="h-4 w-4" /></IconBtn>
      <IconBtn title="Play / stop (Space)" onClick={() => act("play")} active={playing}>{playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}</IconBtn>
      <IconBtn title="Step forward 1 frame (→)" onClick={() => act("step+1")}><StepForward className="h-4 w-4" /></IconBtn>
      <IconBtn title="Go to Out (Shift+O)" onClick={() => act("goOut")}><ChevronLast className="h-4 w-4" /></IconBtn>
      {target === "source" ? (<>
        <IconBtn title="Insert (,)" onClick={() => placeFromSource(ctx, "insert")} className="ml-2"><ArrowDownToLine className="h-4 w-4" /></IconBtn>
        <IconBtn title="Overwrite (.)" onClick={() => placeFromSource(ctx, "overwrite")}><Braces className="h-4 w-4" /></IconBtn>
      </>) : (<>
        <IconBtn title="Lift (;)" onClick={() => act("lift")} className="ml-2"><ArrowUpFromLine className="h-4 w-4" /></IconBtn>
        <IconBtn title="Extract (')" onClick={() => act("extract")}><ArrowUpFromLine className="h-4 w-4 rotate-180" /></IconBtn>
      </>)}
    </div>
  );
}

export function SourceMonitor({ ctx }: { ctx: Ctx }) {
  const s = ctx.store;
  const mediaId = useEd(s, (x) => x.sourceId);
  const project = useEd(s, (x) => x.project);
  const frame = useEd(s, (x) => x.sourceFrame);
  const rate = useEd(s, (x) => x.sourceRate);
  const vref = useRef<HTMLVideoElement | null>(null);
  const m = project.media.find((x) => x.id === mediaId);
  const seq = activeSequence(project);
  const fps = fpsOf(seq.rate);
  const len = m ? mediaLengthIn(seq, m) : 1;

  // paused: seek to the frame. playing forward: native playback; reverse / fast: seek per tick
  useEffect(() => {
    const el = vref.current;
    if (!el || !m) return;
    if (rate === 0) {
      el.pause();
      const want = (frame + 0.5) / fps;
      if (Math.abs(el.currentTime - want) > 0.45 / fps) el.currentTime = want;
    }
  }, [frame, rate, fps, m]);
  useEffect(() => {
    const el = vref.current;
    if (!el || !m || rate === 0) return;
    let raf = 0;
    const t0 = performance.now(), f0 = s.state.sourceFrame;
    if (rate > 0 && rate <= 4) {
      el.muted = rate !== 1;
      el.playbackRate = rate;
      el.currentTime = (f0 + 0.5) / fps;
      void el.play().catch(() => {});
    }
    const tick = () => {
      raf = requestAnimationFrame(tick);
      let f: number;
      if (rate > 0 && rate <= 4) f = Math.floor(el.currentTime * fps);
      else { f = Math.floor(f0 + ((performance.now() - t0) / 1000) * fps * rate); el.currentTime = (Math.max(0, f) + 0.5) / fps; }
      if (f < 0 || f >= len) { s.set({ sourceRate: 0, sourceFrame: Math.max(0, Math.min(len - 1, f)) }); return; }
      if (f !== s.state.sourceFrame) s.set({ sourceFrame: f });
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); el.pause(); el.muted = false; };
  }, [rate, m, fps, len, s]);

  const drag = (video: boolean, audio: boolean) => (e: React.DragEvent) => {
    if (!m) return;
    e.dataTransfer.setData("application/x-dh-source", JSON.stringify({ mediaId: m.id, video, audio }));
    e.dataTransfer.effectAllowed = "copy";
  };
  const dur = m ? (m.srcOut ?? len - 1) - (m.srcIn ?? 0) + 1 : 0;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 bg-black" draggable={!!m} onDragStart={drag(true, true)}>
        {m ? (
          <video key={m.id} ref={vref} src={ctx.player.url(m.id, "proxy")} preload="auto" playsInline className="absolute inset-0 h-full w-full object-contain"
            onLoadedData={(e) => { (e.target as HTMLVideoElement).currentTime = (s.state.sourceFrame + 0.5) / fps; }} />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-[11px] text-[hsl(var(--fg-dim))]">Double-click a clip in the Project panel to open it here.</div>
        )}
      </div>
      <div className="dense flex h-7 shrink-0 items-center gap-2 px-2">
        <Timecode store={s} frames={frame} rate={seq.rate} onSet={(f) => s.set({ sourceFrame: Math.min(len - 1, f), sourceRate: 0 })} />
        <span className="min-w-0 flex-1 truncate text-center text-[10px] text-[hsl(var(--fg-dim))]">{m?.name ?? ""}{m && m.proxyStatus !== "ready" && m.hasVideo ? " · proxy building" : ""}</span>
        {m && (<>
          <span draggable onDragStart={drag(true, false)} title="Drag video only" className="cursor-grab text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--accent-base))]"><Film className="h-3.5 w-3.5" /></span>
          <span draggable onDragStart={drag(false, true)} title="Drag audio only" className="cursor-grab text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--accent-base))]"><Music className="h-3.5 w-3.5" /></span>
        </>)}
        <Timecode store={s} frames={dur} rate={seq.rate} className="!text-[hsl(var(--fg-secondary))]" title="In to Out duration" />
      </div>
      <ScrubBar length={len} frame={frame} onSeek={(f) => s.set({ sourceFrame: f, sourceRate: 0, focus: "source" })} inP={m?.srcIn} outP={m?.srcOut} markers={m?.markers} />
      <div className="py-1"><TransportRow ctx={ctx} target="source" /></div>
    </div>
  );
}

export function ProgramMonitor({ ctx, player }: { ctx: Ctx; player: Player }) {
  const s = ctx.store;
  const cref = useRef<HTMLCanvasElement | null>(null);
  const project = useEd(s, (x) => x.project);
  const playhead = useEd(s, (x) => x.playhead);
  const res = useEd(s, (x) => x.resolution);
  const dropped = useEd(s, (x) => x.dropped);
  const seq = activeSequence(project);
  useEffect(() => { player.canvas = cref.current; s.set({}); return () => { player.canvas = null; }; }, [player, s]);
  const end = Math.max(1, sequenceEnd(seq));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black">
        <canvas ref={cref} aria-label="Program monitor" className="h-full w-full object-contain" />
      </div>
      <div className="dense flex h-7 shrink-0 items-center gap-2 px-2">
        <Timecode store={s} frames={playhead} rate={seq.rate} onSet={(f) => s.set({ playhead: f, rate: 0 })} />
        <span title={dropped ? "Frames are dropping: try 1/4 resolution" : "No dropped frames"} className={cx("h-2 w-2 rounded-full", dropped ? "bg-[hsl(var(--status-warn))]" : "bg-[hsl(var(--status-ok)/0.6)]")} />
        <span className="flex-1" />
        <select aria-label="Playback resolution" value={res} onChange={(e) => s.set({ resolution: Number(e.target.value) as 1 | 2 | 4 })}
          className="h-6 min-h-0 rounded-[var(--radius)] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset))] px-1 text-[11px] text-[hsl(var(--fg-secondary))]">
          <option value={1}>Full</option><option value={2}>1/2</option><option value={4}>1/4</option>
        </select>
        <Timecode store={s} frames={end} rate={seq.rate} className="!text-[hsl(var(--fg-secondary))]" title="Sequence duration" />
      </div>
      <ScrubBar length={end + 1} frame={playhead} onSeek={(f) => s.set({ playhead: f, rate: 0, focus: "program" })} inP={seq.inPoint} outP={seq.outPoint} markers={seq.markers} />
      <div className="py-1"><TransportRow ctx={ctx} target="program" /></div>
    </div>
  );
}

export { sourceMedia };
