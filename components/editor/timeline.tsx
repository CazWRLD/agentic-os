"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, Link2, Lock, LockOpen, Magnet, Plus, Unlink } from "lucide-react";
import type { MediaRef, Project, Sequence, Track, TrackItem } from "@/lib/editor/model";
import { activeSequence, audioTracks, findItem, fpsOf, itemAt, mediaLengthIn, sequenceEnd, videoTracks } from "@/lib/editor/model";
import * as C from "@/lib/editor/commands";
import { SNAP_PX, snap, snapPoints, snapRange } from "@/lib/editor/snapping";
import { framesToTC } from "@/lib/editor/timecode";
import { resolveThreePoint } from "@/lib/editor/three-point";
import { paramAt } from "@/lib/editor/render-plan";
import type { EffectType, TransitionType } from "@/lib/editor/model";
import { shown, useEd } from "./store";
import { type Ctx, runAction, setViewW, viewW } from "./actions";
import { previewHash } from "./player";
import { IconBtn, Timecode, cx, tokenColor } from "./ui";

const RULER = 30;
const HEAD = 136;
const DIVIDER = 6;

type Row = { track: Track; y: number; h: number };

function layoutRows(seq: Sequence, vh: number, ah: number): { rows: Row[]; total: number } {
  const rows: Row[] = [];
  let y = 0;
  for (const t of [...videoTracks(seq)].reverse()) { rows.push({ track: t, y, h: vh }); y += vh; }
  y += DIVIDER;
  for (const t of audioTracks(seq)) { rows.push({ track: t, y, h: ah }); y += ah; }
  return { rows, total: y + 40 };
}

/** Tick spacing ladder: labels at least ~90 px apart. */
function tickStep(ppf: number, fps: number) {
  const f = Math.round(fps);
  const ladder = [1, 2, 5, 10, f, 2 * f, 5 * f, 10 * f, 30 * f, 60 * f, 300 * f, 600 * f, 1800 * f, 3600 * f];
  return ladder.find((s) => s * ppf >= 90) ?? ladder[ladder.length - 1];
}

// media caches shared by redraws
const thumbCache = new Map<string, HTMLImageElement>();
const peakCache = new Map<string, Int8Array | "loading" | "none">();

type DragState =
  | { kind: "move"; ids: string[]; x0: number; y0: number; row0: Row; delta: number; vt: number; at: number; dur: number; start: number; end: number; moved: boolean }
  | { kind: "trim"; id: string; edge: "start" | "end"; mode: C.TrimMode; linked: boolean; x0: number; edgeF: number; delta: number }
  | { kind: "slip" | "slide"; id: string; x0: number; delta: number }
  | { kind: "pan"; x0: number; scroll0: number }
  | { kind: "scrub" };

export function Timeline({ ctx }: { ctx: Ctx }) {
  const s = ctx.store;
  const project = useEd(s, shown);
  const committed = useEd(s, (x) => x.project);
  const playhead = useEd(s, (x) => x.playhead);
  const selection = useEd(s, (x) => x.selection);
  const tool = useEd(s, (x) => x.tool);
  const ppf = useEd(s, (x) => x.pxPerFrame);
  const scroll = useEd(s, (x) => x.scroll);
  const vh = useEd(s, (x) => x.videoH);
  const ah = useEd(s, (x) => x.audioH);
  const snapAt = useEd(s, (x) => x.snapAt);
  const rate = useEd(s, (x) => x.rate);
  const jobs = useEd(s, (x) => x.jobs);
  const seq = activeSequence(project);
  const fps = fpsOf(seq.rate);
  const { rows, total } = useMemo(() => layoutRows(seq, vh, ah), [seq, vh, ah]);
  const laneRef = useRef<HTMLCanvasElement | null>(null);
  const rulerRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<DragState | null>(null);
  const [width, setWidth] = useState(800);
  const [menu, setMenu] = useState<{ x: number; y: number; item?: string; track?: string } | null>(null);
  const [, bump] = useState(0);
  const [cursor, setCursor] = useState("default");

  // lane width tracking
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { const w = Math.max(100, el.clientWidth - HEAD); setWidth(w); setViewW(w); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // page scroll during playback
  useEffect(() => {
    if (!rate) return;
    const view = width / ppf;
    if (playhead > scroll + view * 0.98 || playhead < scroll) s.set({ scroll: Math.max(0, playhead - (rate > 0 ? 0 : view * 0.9)) });
  }, [playhead, rate, scroll, width, ppf, s]);

  // media thumbnails / waveforms
  const loadMedia = useCallback((m: MediaRef) => {
    if (m.thumbs && !thumbCache.has(m.id)) {
      const img = new Image();
      img.onload = () => bump((n) => n + 1);
      img.src = `/api/editor/media/${m.id}?kind=thumbs&t=${encodeURIComponent(ctx.token)}&n=${m.thumbs}`;
      thumbCache.set(m.id, img);
    }
    if (m.peaks && !peakCache.has(m.id)) {
      peakCache.set(m.id, "loading");
      void fetch(`/api/editor/media/${m.id}?kind=peaks`, { headers: { authorization: `Bearer ${ctx.token}` } })
        .then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => { peakCache.set(m.id, b ? new Int8Array(b) : "none"); bump((n) => n + 1); })
        .catch(() => peakCache.set(m.id, "none"));
    }
  }, [ctx.token]);
  useEffect(() => { for (const m of project.media) loadMedia(m); }, [project.media, loadMedia]);

  const xOf = useCallback((f: number) => (f - scroll) * ppf, [scroll, ppf]);
  const fOf = useCallback((x: number) => Math.round(scroll + x / ppf), [scroll, ppf]);

  // ---------- drawing ----------
  useEffect(() => {
    const lane = laneRef.current, ruler = rulerRef.current;
    if (!lane || !ruler) return;
    const css = getComputedStyle(lane);
    const col = (v: string, a = 1) => tokenColor(css, v, a);
    const dpr = window.devicePixelRatio || 1;
    const W = width;
    for (const [c, h] of [[lane, total], [ruler, RULER]] as const) {
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(h * dpr); }
      c.style.width = `${W}px`; c.style.height = `${h}px`;
    }
    const g = lane.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, total);
    g.font = "11px var(--font-body), monospace";
    g.textBaseline = "top";
    const sel = new Set(selection);
    const inA = seq.inPoint, outB = seq.outPoint !== undefined ? seq.outPoint + 1 : undefined;
    for (const r of rows) {
      g.fillStyle = col("--bg-inset", r.track.kind === "video" ? 0.9 : 0.75);
      g.fillRect(0, r.y, W, r.h - 1);
      g.fillStyle = col("--border-default"); g.fillRect(0, r.y + r.h - 1, W, 1);
      if (inA !== undefined || outB !== undefined) {
        const a = xOf(inA ?? 0), b = xOf(outB ?? sequenceEnd(seq));
        g.fillStyle = col("--accent-base", 0.06); g.fillRect(a, r.y, b - a, r.h - 1);
      }
      for (const it of r.track.items) {
        const x = xOf(it.start), w = Math.max(1, (it.end - it.start) * ppf);
        if (x > W || x + w < 0) continue;
        const y = r.y + 2, h = r.h - 5;
        g.save();
        g.globalAlpha = it.enabled ? 1 : 0.4;
        const media = it.source ? project.media.find((m) => m.id === it.source!.mediaId) : undefined;
        if (it.kind === "adjustment") {
          g.fillStyle = col("--fg-dim", 0.18); g.fillRect(x, y, w, h);
          g.strokeStyle = col("--fg-dim", 0.45); g.lineWidth = 1;
          g.beginPath(); g.rect(x, y, w, h); g.clip();
          for (let k = -h; k < w; k += 7) { g.beginPath(); g.moveTo(x + k, y + h); g.lineTo(x + k + h, y); g.stroke(); }
        } else if (r.track.kind === "video") {
          g.fillStyle = col("--accent-dim"); g.fillRect(x, y, w, h);
          g.beginPath(); g.rect(x, y, w, h); g.clip();
          const img = media && thumbCache.get(media.id);
          if (img?.complete && img.naturalWidth && media?.thumbs && h > 24) {
            const n = media.thumbs, tw = img.naturalWidth / n, th = img.naturalHeight;
            const dh = h - 14, dw = (dh * tw) / th;
            const srcSec = it.srcIn / fps;
            const k = Math.min(n - 1, Math.floor((srcSec / Math.max(0.01, media.durationSec)) * n));
            g.globalAlpha *= 0.85;
            g.drawImage(img, k * tw, 0, tw, th, x + 1, y + 13, Math.min(dw, w - 2), dh);
            g.globalAlpha = it.enabled ? 1 : 0.4;
          }
        } else {
          g.fillStyle = col("--status-info-dim"); g.fillRect(x, y, w, h);
          g.beginPath(); g.rect(x, y, w, h); g.clip();
          const pk = media && peakCache.get(media.id);
          if (pk instanceof Int8Array && media?.peaks) {
            g.fillStyle = col("--status-info", 0.85);
            const mid = y + h / 2 + 5, amp = (h - 14) / 2;
            const gain = Math.pow(10, ((it.audio?.gainDb ?? 0) + (it.audio ? paramAt(it, it.audio.volumeDb, it.start) : 0)) / 20);
            const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(W, Math.ceil(x + w));
            for (let px = x0; px < x1; px++) {
              const fA = it.srcIn + (px - x) / ppf, fB = it.srcIn + (px + 1 - x) / ppf;
              const a = Math.floor((fA / fps) * media.peaks), b = Math.max(a + 1, Math.floor((fB / fps) * media.peaks));
              let lo = 0, hi = 0;
              for (let q = a; q < b && q * 2 + 1 < pk.length; q++) { lo = Math.min(lo, pk[q * 2]); hi = Math.max(hi, pk[q * 2 + 1]); }
              const yl = Math.max(-1, (lo / 127) * gain), yh = Math.min(1, (hi / 127) * gain);
              g.fillRect(px, mid - yh * amp, 1, Math.max(1, (yh - yl) * amp));
            }
          }
        }
        g.restore();
        g.save();
        g.globalAlpha = it.enabled ? 1 : 0.4;
        g.strokeStyle = sel.has(it.id) ? col("--accent-base") : col(r.track.kind === "video" ? "--accent-base" : "--status-info", 0.6);
        g.lineWidth = sel.has(it.id) ? 2 : 1;
        if (sel.has(it.id)) { g.shadowColor = col("--accent-base", 0.6); g.shadowBlur = 6; }
        g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        g.shadowBlur = 0;
        g.beginPath(); g.rect(x, y, w, h); g.clip();
        g.fillStyle = col("--fg-primary");
        const fxMark = it.effects.length ? " ƒx" : "";
        if (w > 18) g.fillText(`${it.linkGroup ? "" : "⌁ "}${it.name}${fxMark}`, x + 4, y + 1);
        // opacity / volume rubber band + keyframes on the selected clip
        if (sel.has(it.id) && h > 20) {
          const pr = r.track.kind === "video" ? it.opacity.value : it.audio?.volumeDb;
          if (pr) {
            const toY = (v: number) => (r.track.kind === "video" ? y + h - 3 - (v / 100) * (h - 16) : y + 13 + (h - 16) * Math.min(1, Math.max(0, (6 - v) / 66)));
            g.strokeStyle = col("--status-warn", 0.9); g.lineWidth = 1; g.beginPath();
            for (let px = Math.max(x, 0); px <= Math.min(x + w, W); px += 2) {
              const fr = it.start + (px - x) / ppf;
              const yy = toY(paramAt(it, pr, fr));
              if (px === Math.max(x, 0)) g.moveTo(px, yy); else g.lineTo(px, yy);
            }
            g.stroke();
            for (const k of pr.keyframes ?? []) {
              const kx = xOf(it.start + (k.f - it.srcIn)), ky = toY(k.v);
              g.fillStyle = col("--status-warn"); g.beginPath(); g.moveTo(kx, ky - 4); g.lineTo(kx + 4, ky); g.lineTo(kx, ky + 4); g.lineTo(kx - 4, ky); g.closePath(); g.fill();
            }
          }
        }
        g.restore();
        // transitions
        for (const [tr, edge] of [[it.transitionIn, "in"], [it.transitionOut, "out"]] as const) {
          if (!tr) continue;
          const d = tr.duration;
          const a = edge === "in" ? (tr.align === "start" ? it.start : tr.align === "end" ? it.start - d : it.start - Math.floor(d / 2)) : it.end - d;
          const tx = xOf(a), tw = d * ppf;
          g.save(); g.fillStyle = col("--fg-primary", 0.16); g.fillRect(tx, y + h - 12, tw, 10);
          g.strokeStyle = col("--fg-primary", 0.5); g.strokeRect(tx + 0.5, y + h - 11.5, tw - 1, 9);
          g.beginPath(); g.moveTo(tx, y + h - 2); g.lineTo(tx + tw, y + h - 12); g.stroke(); g.restore();
        }
      }
      if (r.track.locked) {
        g.save(); g.strokeStyle = col("--fg-dim", 0.35); g.beginPath(); g.rect(0, r.y, W, r.h - 1); g.clip();
        for (let k = -r.h; k < W; k += 9) { g.beginPath(); g.moveTo(k, r.y + r.h); g.lineTo(k + r.h, r.y); g.stroke(); }
        g.restore();
      }
    }
    // divider between video and audio
    const vEnd = rows.filter((r) => r.track.kind === "video").reduce((m, r) => Math.max(m, r.y + r.h), 0);
    g.fillStyle = col("--border-strong"); g.fillRect(0, vEnd + DIVIDER / 2 - 1, W, 2);
    // playhead and snap line
    const px = xOf(playhead);
    g.fillStyle = col("--status-err"); g.fillRect(Math.round(px), 0, 1, total);
    if (snapAt !== null) { g.fillStyle = col("--status-warn"); g.fillRect(Math.round(xOf(snapAt)), 0, 1, total); }

    // ---------- ruler ----------
    const rg = ruler.getContext("2d")!;
    rg.setTransform(dpr, 0, 0, dpr, 0, 0);
    rg.clearRect(0, 0, W, RULER);
    rg.fillStyle = col("--bg-elevated"); rg.fillRect(0, 0, W, RULER);
    if (inA !== undefined || outB !== undefined) {
      const a = xOf(inA ?? 0), b = xOf(outB ?? sequenceEnd(seq));
      rg.fillStyle = col("--accent-base", 0.22); rg.fillRect(a, 4, b - a, RULER - 4);
    }
    // render strip: green where a finished preview matches the current edit
    const done = jobs.filter((j) => j.kind === "preview" && j.status === "done" && j.range);
    for (const j of done) {
      const [a, b] = j.range!;
      if (j.hash !== previewHash(committed, a, b)) continue;
      rg.fillStyle = col("--status-ok"); rg.fillRect(xOf(a), 0, (b - a) * ppf, 3);
    }
    const stepF = tickStep(ppf, fps);
    const first = Math.floor(scroll / stepF) * stepF;
    rg.fillStyle = col("--fg-dim"); rg.font = "16px var(--font-display), monospace"; rg.textBaseline = "top";
    for (let f = first; f < scroll + W / ppf + stepF; f += stepF) {
      const x = xOf(f);
      rg.fillRect(Math.round(x), RULER - 10, 1, 10);
      rg.fillText(stepF < fps ? framesToTC(f, seq.rate).slice(3) : framesToTC(f, seq.rate).slice(0, 8), x + 3, 4);
      const minor = stepF / 5;
      if (minor * ppf >= 6) for (let k = 1; k < 5; k++) rg.fillRect(Math.round(xOf(f + minor * k)), RULER - 5, 1, 5);
    }
    const mcol: Record<string, string> = { green: "--status-ok", amber: "--status-warn", red: "--status-err", cyan: "--status-info", white: "--fg-primary" };
    for (const m of seq.markers) {
      const x = xOf(m.f);
      rg.fillStyle = col(mcol[m.color] ?? "--status-ok");
      rg.beginPath(); rg.moveTo(x - 5, 3); rg.lineTo(x + 5, 3); rg.lineTo(x + 5, 9); rg.lineTo(x, 13); rg.lineTo(x - 5, 9); rg.closePath(); rg.fill();
    }
    rg.fillStyle = col("--status-err");
    rg.beginPath(); rg.moveTo(px - 6, RULER - 10); rg.lineTo(px + 6, RULER - 10); rg.lineTo(px, RULER); rg.closePath(); rg.fill();
  }, [project, committed, rows, total, width, ppf, scroll, playhead, selection, snapAt, seq, fps, xOf, jobs]);

  // ---------- hit testing on the model ----------
  const rowAt = useCallback((y: number) => rows.find((r) => y >= r.y && y < r.y + r.h) ?? null, [rows]);
  const hit = (x: number, y: number) => {
    const row = rowAt(y);
    if (!row) return { row: null as Row | null, item: null as TrackItem | null, edge: null as "start" | "end" | null };
    const f = scroll + x / ppf;
    let item: TrackItem | null = null, edge: "start" | "end" | null = null;
    for (const it of row.track.items) {
      const xs = xOf(it.start), xe = xOf(it.end);
      if (Math.abs(x - xs) <= 6 && x >= xs - 6) { item = it; edge = "start"; }
      if (Math.abs(x - xe) <= 6) { item = it; edge = "end"; break; }
      if (!item && f >= it.start && f < it.end) item = it;
    }
    if (item && edge && (item.end - item.start) * ppf < 16) edge = (x - xOf(item.start)) < (item.end - item.start) * ppf / 2 ? "start" : "end";
    return { row, item, edge };
  };
  const thr = () => SNAP_PX / ppf;
  const snapOn = () => activeSequence(s.state.project).settings.snapping;
  const local = (e: React.PointerEvent | React.DragEvent | PointerEvent) => {
    const r = laneRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const linkedIds = (ids: string[], alt: boolean) => {
    const sq = activeSequence(s.state.project);
    if (alt || !sq.settings.linkedSelection) return ids;
    const groups = new Set(ids.map((id) => findItem(sq, id)?.item.linkGroup).filter(Boolean));
    return [...new Set([...ids, ...sq.tracks.flatMap((t) => t.items.filter((i) => i.linkGroup && groups.has(i.linkGroup)).map((i) => i.id))])];
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    s.set({ focus: "timeline" });
    setMenu(null);
    const { x, y } = local(e);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (tool === "hand" || e.button === 1) { drag.current = { kind: "pan", x0: x, scroll0: scroll }; return; }
    if (tool === "zoom") { const f = fOf(x); const k = e.altKey ? 1 / 1.6 : 1.6; const n = Math.max(0.005, Math.min(40, ppf * k)); s.set({ pxPerFrame: n, scroll: Math.max(0, f - x / n) }); return; }
    const h = hit(x, y);
    if (tool === "razor") {
      if (!h.row) return;
      let f = fOf(x);
      if (snapOn()) f = snap(f, snapPoints(seq), thr()).f;
      s.run(C.razor(f, e.shiftKey ? "all" : [h.row.track.id]));
      return;
    }
    if (tool === "track") {
      if (!h.row) return;
      const f = fOf(x);
      const tracks = e.shiftKey ? seq.tracks : [h.row.track];
      s.set({ selection: tracks.flatMap((t) => t.items.filter((i) => i.end > f).map((i) => i.id)) });
      return;
    }
    if (!h.item) { if (!e.shiftKey) s.set({ selection: [] }); return; }
    const it = h.item;
    if (tool === "slip" || tool === "slide") {
      s.set({ selection: linkedIds([it.id], e.altKey) });
      drag.current = { kind: tool, id: it.id, x0: x, delta: 0 };
      return;
    }
    if (h.edge && (tool === "select" || tool === "ripple" || tool === "roll")) {
      const mode: C.TrimMode = tool === "ripple" ? "ripple" : tool === "roll" ? "roll" : (e.ctrlKey ? "ripple" : "regular");
      s.set({ selection: linkedIds([it.id], e.altKey) });
      drag.current = { kind: "trim", id: it.id, edge: h.edge, mode, linked: !e.altKey, x0: x, edgeF: h.edge === "start" ? it.start : it.end, delta: 0 };
      return;
    }
    if (tool !== "select") { s.set({ selection: linkedIds([it.id], e.altKey) }); return; }
    // selection + move
    let ids = linkedIds([it.id], e.altKey);
    if (e.shiftKey) {
      const cur = new Set(s.state.selection);
      const on = cur.has(it.id);
      for (const id of ids) { if (on) cur.delete(id); else cur.add(id); }
      s.set({ selection: [...cur] });
      return;
    }
    if (s.state.selection.includes(it.id)) ids = linkedIds(s.state.selection, e.altKey);
    s.set({ selection: ids });
    const its = ids.map((id) => findItem(seq, id)?.item).filter((x): x is TrackItem => !!x);
    drag.current = { kind: "move", ids, x0: x, y0: y, row0: h.row!, delta: 0, vt: 0, at: it.start, dur: 0, start: Math.min(...its.map((i) => i.start)), end: Math.max(...its.map((i) => i.end)), moved: false };
  };

  const onMove = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    const d = drag.current;
    if (!d) {
      const h = hit(x, y);
      const c = tool === "razor" ? "crosshair" : tool === "hand" ? "grab" : tool === "zoom" ? "zoom-in" : h.edge && ["select", "ripple", "roll"].includes(tool) ? "ew-resize" : tool === "slip" || tool === "slide" ? (h.item ? "ew-resize" : "default") : "default";
      if (c !== cursor) setCursor(c);
      return;
    }
    const p = s.state.project;
    const sq = activeSequence(p);
    let df = Math.round((x - (("x0" in d) ? d.x0 : 0)) / ppf);
    if (d.kind === "pan") { s.set({ scroll: Math.max(0, d.scroll0 - (x - d.x0) / ppf) }); return; }
    if (d.kind === "move") {
      if (!d.moved && Math.abs(x - d.x0) < 3 && Math.abs(y - d.y0) < 3) return;
      d.moved = true;
      let snapAt: number | null = null;
      if (snapOn()) {
        const r = snapRange(d.start + df, d.end + df, snapPoints(sq, new Set(d.ids), s.state.playhead), thr());
        if (r.at !== null) { df += r.delta; snapAt = r.at; }
      }
      const row = rowAt(y);
      let vt = 0;
      if (row && row.track.kind === d.row0.track.kind) vt = row.track.index - d.row0.track.index;
      d.delta = df; d.vt = vt;
      const cmd = C.move(d.ids, df, d.row0.track.kind === "video" ? { videoTrackDelta: vt, mode: e.ctrlKey ? "insert" : "overwrite" } : { audioTrackDelta: vt, mode: e.ctrlKey ? "insert" : "overwrite" });
      if (!s.preview(cmd)) s.set({ drag: null });
      s.set({ snapAt });
      return;
    }
    if (d.kind === "trim") {
      let snapAt: number | null = null;
      if (snapOn()) {
        const r = snap(d.edgeF + df, snapPoints(sq, new Set([d.id]), s.state.playhead), thr());
        if (r.snapped) { df = r.f - d.edgeF; snapAt = r.f; }
      }
      d.delta = df;
      const r = s.preview(C.trim(d.id, d.edge, df, d.mode, { linked: d.linked }));
      if (!r) s.set({ drag: null });
      s.set({ snapAt });
      s.say(`${d.mode === "regular" ? "Trim" : d.mode === "ripple" ? "Ripple trim" : "Roll"} ${r && (r.result as number) >= 0 ? "+" : ""}${r ? r.result : 0} frames`);
      return;
    }
    if (d.kind === "slip") { d.delta = -df; const r = s.preview(C.slip(d.id, -df)); if (r) s.say(`Slip ${r.result} frames`); return; }
    if (d.kind === "slide") { d.delta = df; const r = s.preview(C.slide(d.id, df)); if (r) s.say(`Slide ${r.result} frames`); return; }
  };

  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === "pan" || d.kind === "scrub") return;
    if (d.kind === "move") {
      if (!d.moved || (!d.delta && !d.vt)) { s.set({ drag: null, snapAt: null }); return; }
      s.run(C.move(d.ids, d.delta, d.row0.track.kind === "video" ? { videoTrackDelta: d.vt, mode: e.ctrlKey ? "insert" : "overwrite" } : { audioTrackDelta: d.vt, mode: e.ctrlKey ? "insert" : "overwrite" }));
      return;
    }
    if (!d.delta) { s.set({ drag: null, snapAt: null }); return; }
    if (d.kind === "trim") s.run(C.trim(d.id, d.edge, d.delta, d.mode, { linked: d.linked }));
    else if (d.kind === "slip") s.run(C.slip(d.id, d.delta));
    else if (d.kind === "slide") s.run(C.slide(d.id, d.delta));
  };

  // ruler scrub (Shift snaps to edits and markers)
  const scrubTo = (e: React.PointerEvent) => {
    const r = rulerRef.current!.getBoundingClientRect();
    let f = Math.max(0, fOf(e.clientX - r.left));
    if (e.shiftKey) f = snap(f, snapPoints(seq), thr()).f;
    s.set({ playhead: f, rate: 0 });
  };

  // ctrl/alt+wheel zoom at the cursor, shift+wheel horizontal scroll
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const lane = laneRef.current;
      if (!lane) return;
      const st = s.state;
      if (e.ctrlKey || e.altKey) {
        e.preventDefault();
        const x = e.clientX - lane.getBoundingClientRect().left;
        const f = st.scroll + x / st.pxPerFrame;
        const n = Math.max(0.005, Math.min(40, st.pxPerFrame * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
        s.set({ pxPerFrame: n, scroll: Math.max(0, f - x / n) });
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        s.set({ scroll: Math.max(0, st.scroll + (e.deltaX || e.deltaY) / st.pxPerFrame) });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [s]);

  // ---------- drops from the Project panel, Source monitor and Effects panel ----------
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const { x, y } = local(e);
    const row = rowAt(y);
    const fx = e.dataTransfer.getData("application/x-dh-effect");
    if (fx) {
      const it = row ? itemAt(row.track, scroll + x / ppf) : null;
      if (!it) return s.say("Drop the effect onto a clip.", "error");
      const o = JSON.parse(fx) as { effect?: EffectType; transition?: TransitionType };
      if (o.effect) s.run(C.addEffect(it.id, o.effect));
      if (o.transition) {
        const fr = scroll + x / ppf;
        const side = fr - it.start < it.end - fr ? "in" : "out";
        s.run(C.setTransition(it.id, side, { type: o.transition, duration: Math.round(fps), align: "center" }));
      }
      s.set({ selection: [it.id] });
      return;
    }
    const raw = e.dataTransfer.getData("application/x-dh-source");
    if (!raw || !row) return;
    const o = JSON.parse(raw) as { mediaId: string; video: boolean; audio: boolean };
    const p = s.state.project;
    const sq = activeSequence(p);
    const m = p.media.find((mm) => mm.id === o.mediaId);
    if (!m) return;
    let at = Math.max(0, fOf(x));
    const r0 = resolveThreePoint({ srcIn: m.srcIn, srcOut: m.srcOut, playhead: at, clipLen: mediaLengthIn(sq, m) });
    if (!r0.ok) return s.say(r0.error, "error");
    if (snapOn()) { const r = snapRange(at, at + r0.length, snapPoints(sq), thr()); at += r.delta; }
    const vt = row.track.kind === "video" ? row.track : videoTracks(sq).find((t) => t.index === row.track.index) ?? videoTracks(sq)[0];
    const atk = row.track.kind === "audio" ? row.track : audioTracks(sq).find((t) => t.index === row.track.index) ?? audioTracks(sq)[0];
    const ids = s.run(C.place(e.ctrlKey ? "insert" : "overwrite", { mediaId: m.id, srcIn: r0.srcIn, length: r0.length, at: Math.max(0, at), videoTrackId: vt?.id, audioTrackId: atk?.id, video: o.video, audio: o.audio }));
    if (ids) s.set({ selection: ids, focus: "timeline" });
  };

  const end = Math.max(sequenceEnd(seq), 1);
  const span = Math.max(end * 1.15, scroll + width / ppf);
  const zoomBar = useRef<{ mode: "move" | "l" | "r"; x0: number; scroll0: number; ppf0: number } | null>(null);
  const zbDown = (mode: "move" | "l" | "r") => (e: React.PointerEvent) => { e.stopPropagation(); (e.target as HTMLElement).setPointerCapture(e.pointerId); zoomBar.current = { mode, x0: e.clientX, scroll0: scroll, ppf0: ppf }; };
  const zbMove = (e: React.PointerEvent) => {
    const z = zoomBar.current;
    if (!z) return;
    const df = ((e.clientX - z.x0) / width) * span;
    const viewF = width / z.ppf0;
    if (z.mode === "move") s.set({ scroll: Math.max(0, z.scroll0 + df) });
    else if (z.mode === "r") s.set({ pxPerFrame: Math.max(0.005, Math.min(40, width / Math.max(10, viewF + df))) });
    else { const nv = Math.max(10, viewF - df); s.set({ scroll: Math.max(0, z.scroll0 + viewF - nv), pxPerFrame: Math.max(0.005, Math.min(40, width / nv)) }); }
  };

  const trackBtn = (t: Track, flag: "targeted" | "syncLock" | "locked" | "enabled" | "muted" | "solo", on: boolean, label: string, icon: React.ReactNode) => (
    <button type="button" title={`${label} (Shift+click: all ${t.kind} tracks)`} aria-label={`${label} ${t.name}`} aria-pressed={on}
      onClick={(e) => s.run(C.setTrackFlag(t.id, flag, undefined, e.shiftKey))}
      className={cx("inline-flex h-5 min-h-0 w-5 items-center justify-center rounded-[2px] border text-[10px] leading-none",
        on ? "border-[hsl(var(--accent-base)/0.7)] bg-[hsl(var(--accent-dim))] text-[hsl(var(--accent-base))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]")}>
      {icon}
    </button>
  );

  const menuItem = menu?.item ? findItem(seq, menu.item)?.item : null;
  const doMenu = (a: string) => { setMenu(null); runAction(ctx, a); };

  return (
    <div className="flex h-full min-h-0 flex-col" ref={boxRef}>
      <div className="dense flex h-8 shrink-0 items-center gap-1 border-b border-[hsl(var(--border-default))] px-1.5">
        <Timecode store={s} frames={playhead} rate={seq.rate} onSet={(f) => s.set({ playhead: f, rate: 0 })} className="mr-1 w-[118px] text-left" />
        <IconBtn title={`Snapping ${seq.settings.snapping ? "on" : "off"} (S)`} active={seq.settings.snapping} onClick={() => runAction(ctx, "snap")}><Magnet className="h-3.5 w-3.5" /></IconBtn>
        <IconBtn title={`Linked selection ${seq.settings.linkedSelection ? "on" : "off"}`} active={seq.settings.linkedSelection} onClick={() => s.run(C.setSequenceSetting("linkedSelection", !seq.settings.linkedSelection))}>
          {seq.settings.linkedSelection ? <Link2 className="h-3.5 w-3.5" /> : <Unlink className="h-3.5 w-3.5" />}
        </IconBtn>
        <IconBtn title="Add marker (M)" onClick={() => runAction(ctx, "marker")}><span className="font-[family-name:var(--font-display)] text-[15px]">▼</span></IconBtn>
        <span className="mx-1 h-4 w-px bg-[hsl(var(--border-default))]" />
        <button type="button" title="Add video track" onClick={() => s.run(C.addTrack("video"))} className="inline-flex h-6 min-h-0 items-center gap-0.5 rounded-[var(--radius)] px-1.5 text-[10px] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><Plus className="h-3 w-3" />V</button>
        <button type="button" title="Add audio track" onClick={() => s.run(C.addTrack("audio"))} className="inline-flex h-6 min-h-0 items-center gap-0.5 rounded-[var(--radius)] px-1.5 text-[10px] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><Plus className="h-3 w-3" />A</button>
        <span className="flex-1" />
        <span className="truncate text-[10px] text-[hsl(var(--fg-dim))]">{seq.width}×{seq.height} · {Math.round(fps * 1000) / 1000} fps</span>
      </div>
      <div className="flex shrink-0">
        <div className="shrink-0 border-r border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))]" style={{ width: HEAD, height: RULER }} />
        <canvas ref={rulerRef} className="block cursor-text" aria-label="Time ruler"
          onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { kind: "scrub" }; s.set({ focus: "timeline" }); scrubTo(e); }}
          onPointerMove={(e) => { if (drag.current?.kind === "scrub") scrubTo(e); }}
          onPointerUp={() => { drag.current = null; }} />
      </div>
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="flex" style={{ height: total }}>
          <div className="relative shrink-0 border-r border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))]" style={{ width: HEAD }}>
            {rows.map((r) => (
              <div key={r.track.id} className="dense absolute left-0 right-0 flex items-start gap-1 border-b border-[hsl(var(--border-default))] px-1 pt-1"
                style={{ top: r.y, height: r.h }}
                onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, track: r.track.id }); }}>
                {trackBtn(r.track, "targeted", r.track.targeted, "Target track", <span className="font-[family-name:var(--font-display)] text-[13px]">{r.track.name}</span>)}
                {trackBtn(r.track, "syncLock", r.track.syncLock, "Sync lock", <Link2 className="h-3 w-3" />)}
                {trackBtn(r.track, "locked", r.track.locked, "Lock track", r.track.locked ? <Lock className="h-3 w-3" /> : <LockOpen className="h-3 w-3" />)}
                {r.track.kind === "video"
                  ? trackBtn(r.track, "enabled", r.track.enabled, "Track output", r.track.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />)
                  : (<>{trackBtn(r.track, "muted", !!r.track.muted, "Mute", "M")}{trackBtn(r.track, "solo", !!r.track.solo, "Solo", "S")}</>)}
              </div>
            ))}
          </div>
          <canvas ref={laneRef} className="block touch-none" style={{ cursor }} aria-label="Timeline tracks"
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
            onDoubleClick={(e) => {
              const { x, y } = local(e as unknown as React.PointerEvent);
              const h = hit(x, y);
              if (h.item?.source) s.set({ sourceId: h.item.source.mediaId, sourceFrame: h.item.srcIn, topLeftTab: "source" });
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              const { x, y } = local(e as unknown as React.PointerEvent);
              const h = hit(x, y);
              if (!h.item) return;
              if (!s.state.selection.includes(h.item.id)) s.set({ selection: linkedIds([h.item.id], e.altKey) });
              setMenu({ x: e.clientX, y: e.clientY, item: h.item.id });
            }}
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
            onDrop={onDrop} />
        </div>
      </div>
      <div className="relative h-3.5 shrink-0 border-t border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))]" style={{ marginLeft: HEAD }} onPointerMove={zbMove} onPointerUp={() => { zoomBar.current = null; }}>
        <div className="absolute inset-y-[2px] rounded-full bg-[hsl(var(--fg-dim)/0.45)] hover:bg-[hsl(var(--fg-dim)/0.7)]" onPointerDown={zbDown("move")}
          style={{ left: `${(scroll / span) * 100}%`, width: `${Math.max(2, (width / ppf / span) * 100)}%` }}>
          <div className="absolute inset-y-0 left-0 w-2 cursor-ew-resize rounded-full bg-[hsl(var(--fg-primary)/0.6)]" onPointerDown={zbDown("l")} />
          <div className="absolute inset-y-0 right-0 w-2 cursor-ew-resize rounded-full bg-[hsl(var(--fg-primary)/0.6)]" onPointerDown={zbDown("r")} />
        </div>
      </div>
      {menu && (
        <div className="dense fixed z-50 min-w-[190px] rounded-[var(--radius)] border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-elevated))] py-1 text-[11px] shadow-lg"
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 240) }} onPointerLeave={() => setMenu(null)}>
          {menuItem ? (<>
            <MenuRow onClick={() => doMenu("enable")}>{menuItem.enabled ? "Disable" : "Enable"} <kbd>Shift+E</kbd></MenuRow>
            <MenuRow onClick={() => doMenu("link")}>{menuItem.linkGroup ? "Unlink" : "Link"} <kbd>Alt+L</kbd></MenuRow>
            {menuItem.audio && <MenuRow onClick={() => doMenu("gain")}>Audio gain… <kbd>G</kbd></MenuRow>}
            <MenuRow onClick={() => { setMenu(null); s.run(C.setTransition(menuItem.id, "in", { type: menuItem.audio ? "audio-constant-power" : "cross-dissolve", duration: Math.round(fps), align: "center" })); }}>Add transition at start</MenuRow>
            {(menuItem.transitionIn || menuItem.transitionOut) && <MenuRow onClick={() => { setMenu(null); s.run(C.batch("remove transitions", [C.setTransition(menuItem.id, "in", null), C.setTransition(menuItem.id, "out", null)])); }}>Remove transitions</MenuRow>}
            <MenuRow onClick={() => doMenu("rippleDelete")}>Ripple delete <kbd>Shift+Del</kbd></MenuRow>
            <MenuRow onClick={() => doMenu("clear")}>Delete <kbd>Del</kbd></MenuRow>
            {menuItem.source && <MenuRow onClick={() => { setMenu(null); s.set({ bottomLeftTab: "project", focus: "bin", sourceId: menuItem.source!.mediaId }); window.dispatchEvent(new CustomEvent("dh-editor-reveal", { detail: menuItem.source!.mediaId })); }}>Reveal in Project</MenuRow>}
          </>) : menu.track ? (<>
            <MenuRow onClick={() => { setMenu(null); s.run(C.removeTrack(menu.track!)); }}>Delete track</MenuRow>
            <MenuRow onClick={() => { setMenu(null); const t = seq.tracks.find((x) => x.id === menu.track); if (t) s.run(C.addTrack(t.kind)); }}>Add track</MenuRow>
          </>) : null}
        </div>
      )}
    </div>
  );
}

function MenuRow({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex h-7 min-h-0 w-full items-center justify-between gap-4 px-3 text-left text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--accent-dim))] hover:text-[hsl(var(--fg-primary))] [&_kbd]:text-[10px] [&_kbd]:text-[hsl(var(--fg-dim))]">
      {children}
    </button>
  );
}

export type { Project };
export const timelineViewW = viewW;
