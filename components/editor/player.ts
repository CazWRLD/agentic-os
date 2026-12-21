"use client";
/**
 * Program playback: a clock, a pool of hidden <video> elements playing proxies, a Canvas 2D
 * compositor and a Web Audio mix with master meters. Timing, track order, transitions and
 * mute/solo come from lib/editor/render-plan.ts, the same plan the export graph uses.
 *
 * v1 compositor is Canvas 2D (CSS filters + composite operations). Effects are close to, not
 * pixel-identical with, the ffmpeg export; see BUILD notes in the commit message.
 */
import type { EffectInstance, Project, TrackItem } from "@/lib/editor/model";
import { activeSequence, fpsOf, sequenceEnd } from "@/lib/editor/model";
import { type Layer, activeAt, audioLayers, fadeAt, layerSrcFrame, paramAt, videoLayers } from "@/lib/editor/render-plan";
import { type EditorStore, shown } from "./store";

type VEl = { el: HTMLVideoElement; key: string; last: number; seeking: boolean };
type AEl = { el: HTMLAudioElement; key: string; last: number; gain: GainNode; pan: StereoPannerNode };

const BLEND: Record<string, GlobalCompositeOperation> = {
  normal: "source-over", multiply: "multiply", screen: "screen", overlay: "overlay", add: "lighter", "soft-light": "soft-light",
};
const dbToLin = (db: number) => Math.pow(10, db / 20);

export function fnv(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
/** Cache key for a render preview: everything that changes those frames. */
export function previewHash(p: Project, a: number, b: number) {
  const s = activeSequence(p);
  return fnv(JSON.stringify([s.tracks, s.width, s.height, s.rate, p.media.map((m) => [m.id, m.path]), a, b]));
}

export class Player {
  canvas: HTMLCanvasElement | null = null;
  private layerCanvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  private tmpCanvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  private videos = new Map<string, VEl>();
  private audios = new Map<string, AEl>();
  private actx: AudioContext | null = null;
  private master: GainNode | null = null;
  private an: [AnalyserNode, AnalyserNode] | null = null;
  private raf = 0;
  private dirty = true;
  private t0 = 0;
  private f0 = 0;
  private lastRate = 0;
  private stopAt: number | null = null;
  private unsub: (() => void) | null = null;
  private preview: { el: HTMLVideoElement; a: number; b: number; hash: string } | null = null;
  private late = 0;

  constructor(private store: EditorStore, private token: string) {}

  url(mediaId: string, kind = "proxy") { return `/api/editor/media/${mediaId}?kind=${kind}&t=${encodeURIComponent(this.token)}`; }

  start() {
    if (this.raf) return;
    let prev = this.store.state;
    this.unsub = this.store.subscribe(() => {
      const s = this.store.state;
      if (s.project !== prev.project || s.drag !== prev.drag || s.resolution !== prev.resolution || (s.playhead !== prev.playhead && !s.rate)) this.dirty = true;
      if (s.rate !== prev.rate) this.onRate(s.rate, prev.rate);
      prev = s;
    });
    const loop = () => { this.raf = requestAnimationFrame(loop); this.tick(); };
    this.raf = requestAnimationFrame(loop);
  }

  dispose() {
    cancelAnimationFrame(this.raf); this.raf = 0;
    this.unsub?.();
    for (const v of this.videos.values()) { v.el.pause(); v.el.removeAttribute("src"); v.el.load(); }
    for (const a of this.audios.values()) { a.el.pause(); a.el.removeAttribute("src"); a.el.load(); }
    this.videos.clear(); this.audios.clear();
    this.preview?.el.pause();
    void this.actx?.close();
  }

  /** Play [from, to) then stop (Play In to Out). */
  playRange(from: number, to: number) {
    this.store.set({ playhead: from });
    this.stopAt = to;
    this.store.set({ rate: 1 });
  }

  private onRate(rate: number, prev: number) {
    const fps = fpsOf(activeSequence(this.store.state.project).rate);
    void fps;
    this.t0 = performance.now();
    this.f0 = this.store.state.playhead;
    if (rate === 0) { this.stopAt = null; for (const v of this.videos.values()) v.el.pause(); for (const a of this.audios.values()) a.el.pause(); this.preview?.el.pause(); this.dirty = true; }
    if (rate !== 1) for (const a of this.audios.values()) a.el.pause();
    if (rate === 1 && prev !== 1) this.ensureAudio();
    this.lastRate = rate;
  }

  private ensureAudio() {
    if (this.actx) { void this.actx.resume(); return; }
    try {
      const ctx = new AudioContext({ latencyHint: "playback" });
      const master = ctx.createGain();
      const split = ctx.createChannelSplitter(2);
      const l = ctx.createAnalyser(), r = ctx.createAnalyser();
      l.fftSize = r.fftSize = 1024;
      master.connect(ctx.destination); master.connect(split); split.connect(l, 0); split.connect(r, 1);
      this.actx = ctx; this.master = master; this.an = [l, r];
    } catch { /* no audio */ }
  }

  /** Peak level per channel in dBFS (−Infinity when silent). */
  levels(): [number, number] {
    if (!this.an || !this.store.state.rate) return [-Infinity, -Infinity];
    const buf = new Float32Array(1024);
    return this.an.map((a) => { a.getFloatTimeDomainData(buf); let pk = 0; for (const v of buf) pk = Math.max(pk, Math.abs(v)); return pk > 0 ? 20 * Math.log10(pk) : -Infinity; }) as [number, number];
  }

  setPreview(src: string | null, a = 0, b = 0, hash = "") {
    if (!src) { this.preview?.el.pause(); this.preview = null; return; }
    if (this.preview?.hash === hash) return;
    const el = document.createElement("video");
    el.muted = true; el.preload = "auto"; el.playsInline = true; el.src = src;
    this.preview = { el, a, b, hash };
  }

  private video(l: Layer): VEl {
    const key = l.item.id;
    let v = this.videos.get(key);
    if (!v) {
      const el = document.createElement("video");
      el.muted = true; el.preload = "auto"; el.playsInline = true; el.crossOrigin = "anonymous";
      el.src = this.url(l.media!.id);
      v = { el, key, last: 0, seeking: false };
      el.addEventListener("seeked", () => { v!.seeking = false; this.dirty = true; });
      el.addEventListener("loadeddata", () => { this.dirty = true; });
      this.videos.set(key, v);
      this.prune(this.videos, 10);
    }
    v.last = performance.now();
    return v;
  }

  private audio(l: Layer): AEl | null {
    if (!this.actx || !this.master) return null;
    const key = l.item.id;
    let a = this.audios.get(key);
    if (!a) {
      const el = document.createElement("audio");
      el.preload = "auto"; el.crossOrigin = "anonymous"; el.src = this.url(l.media!.id);
      const src = this.actx.createMediaElementSource(el);
      const gain = this.actx.createGain(), pan = this.actx.createStereoPanner();
      src.connect(gain); gain.connect(pan); pan.connect(this.master);
      a = { el, key, last: 0, gain, pan };
      this.audios.set(key, a);
      this.prune(this.audios, 12);
    }
    a.last = performance.now();
    return a;
  }

  private prune<T extends { el: HTMLMediaElement; last: number }>(m: Map<string, T>, max: number) {
    if (m.size <= max) return;
    const old = [...m.entries()].sort((x, y) => x[1].last - y[1].last).slice(0, m.size - max);
    for (const [k, v] of old) { v.el.pause(); v.el.removeAttribute("src"); v.el.load(); m.delete(k); }
  }

  private tick() {
    const s = this.store.state;
    const p = shown(s);
    const seq = activeSequence(p);
    const fps = fpsOf(seq.rate);
    let f = s.playhead;
    if (s.rate) {
      const end = Math.max(1, sequenceEnd(seq));
      const raw = this.f0 + ((performance.now() - this.t0) / 1000) * fps * s.rate;
      f = Math.floor(raw);
      const limit = this.stopAt ?? end;
      if (f >= limit || f < 0) {
        f = Math.max(0, Math.min(limit - 1, f));
        this.store.set({ rate: 0, playhead: f });
        return;
      }
      if (f !== s.playhead) this.store.set({ playhead: f });
      this.syncAudio(p, f, s.rate);
      this.dirty = true;
    }
    if (this.dirty) { this.dirty = false; this.draw(p, f, s.rate); }
  }

  private syncAudio(p: Project, f: number, rate: number) {
    if (rate !== 1 || !this.actx) return;
    const seq = activeSequence(p);
    const fps = fpsOf(seq.rate);
    const live = new Set<string>();
    for (const l of activeAt(audioLayers(p, seq), f)) {
      if (!l.media?.hasAudio) continue;
      const a = this.audio(l);
      if (!a) continue;
      live.add(l.item.id);
      const want = layerSrcFrame(l, f) / fps;
      if (a.el.paused) { a.el.currentTime = want; void a.el.play().catch(() => {}); }
      else if (Math.abs(a.el.currentTime - want) > 0.12) a.el.currentTime = want;
      const it = l.item;
      const db = (it.audio?.gainDb ?? 0) + (it.audio ? paramAt(it, it.audio.volumeDb, f) : 0) + (l.track.volumeDb ?? 0);
      const g = dbToLin(db) * fadeAt(l, f);
      a.gain.gain.setTargetAtTime(g, this.actx.currentTime, 0.015);
      const pan = Math.max(-1, Math.min(1, ((it.audio ? paramAt(it, it.audio.pan, f) : 0) + (l.track.pan ?? 0)) / 100));
      a.pan.pan.setTargetAtTime(pan, this.actx.currentTime, 0.015);
    }
    for (const [k, a] of this.audios) if (!live.has(k) && !a.el.paused) a.el.pause();
  }

  private draw(p: Project, f: number, rate: number) {
    const cv = this.canvas;
    if (!cv || !this.layerCanvas || !this.tmpCanvas) return;
    const seq = activeSequence(p);
    const fps = fpsOf(seq.rate);
    const res = this.store.state.resolution;
    const W = Math.max(2, Math.round(seq.width / res)), H = Math.max(2, Math.round(seq.height / res));
    for (const c of [cv, this.layerCanvas, this.tmpCanvas]) if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over"; ctx.filter = "none";
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);

    // a rendered preview covering this frame wins while playing forward at 1x
    const pv = this.preview;
    if (pv && rate === 1 && f >= pv.a && f < pv.b) {
      const want = (f - pv.a + 0.5) / fps;
      if (pv.el.paused) { pv.el.currentTime = want; void pv.el.play().catch(() => {}); }
      else if (Math.abs(pv.el.currentTime - want) > 0.25) pv.el.currentTime = want;
      for (const v of this.videos.values()) if (!v.el.paused) v.el.pause();
      if (pv.el.readyState >= 2) { ctx.drawImage(pv.el, 0, 0, W, H); return; }
    } else if (pv && !pv.el.paused) pv.el.pause();

    const layers = videoLayers(p, seq);
    const live = activeAt(layers, f);
    const keep = new Set(live.map((l) => l.item.id));
    let late = false;
    for (const l of live) {
      const it = l.item;
      const alpha = Math.max(0, Math.min(1, (paramAt(it, it.opacity.value, f) / 100) * fadeAt(l, f)));
      if (alpha <= 0) continue;
      if (it.kind === "adjustment") {
        if (!it.effects.some((e) => e.enabled)) continue;
        const t = this.tmpCanvas.getContext("2d")!;
        t.clearRect(0, 0, W, H); t.drawImage(cv, 0, 0);
        this.drawLayer(this.tmpCanvas, W, H, it, f, res);
        ctx.save(); ctx.globalAlpha = alpha; ctx.drawImage(this.layerCanvas, 0, 0); ctx.restore();
        continue;
      }
      const v = this.video(l);
      const want = (layerSrcFrame(l, f) + 0.5) / fps;
      const el = v.el;
      if (rate === 1) {
        el.playbackRate = 1;
        if (el.paused) { el.currentTime = want; void el.play().catch(() => {}); }
        else if (Math.abs(el.currentTime - want) > 0.2) el.currentTime = want;
        if (Math.abs(el.currentTime - want) > 1.5 / fps) late = true;
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - want) > 0.45 / fps && !v.seeking) { v.seeking = true; el.currentTime = want; }
      }
      if (el.readyState < 2 || !el.videoWidth) continue;
      this.drawLayer(el, el.videoWidth, el.videoHeight, it, f, res);
      const m = it.motion;
      const x = paramAt(it, m.x, f) / res, y = paramAt(it, m.y, f) / res;
      const ax = paramAt(it, m.anchorX, f) / res, ay = paramAt(it, m.anchorY, f) / res;
      const sc = paramAt(it, m.scale, f) / 100, rot = (paramAt(it, m.rotation, f) * Math.PI) / 180;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.globalCompositeOperation = BLEND[it.opacity.blend] ?? "source-over";
      ctx.translate(x, y); ctx.rotate(rot); ctx.scale(sc, sc); ctx.translate(-ax, -ay);
      ctx.drawImage(this.layerCanvas, 0, 0);
      ctx.restore();
    }
    // pre-roll the next clips so cuts don't stall
    if (rate) for (const l of layers) if (l.item.kind === "clip" && l.from > f && l.from - f < fps && !keep.has(l.item.id)) {
      const v = this.video(l);
      const want = (layerSrcFrame(l, l.from) + 0.5) / fps;
      if (v.el.paused && Math.abs(v.el.currentTime - want) > 0.1 && !v.seeking) { v.seeking = true; v.el.currentTime = want; }
      keep.add(l.item.id);
    }
    for (const [k, v] of this.videos) if (!keep.has(k) && !v.el.paused) v.el.pause();
    if (late) this.late++; else this.late = Math.max(0, this.late - 1);
    const dropped = this.late > 3;
    if (dropped !== this.store.state.dropped) this.store.set({ dropped });
  }

  /** Draw a source (video or the accumulated frame) into the layer canvas, fitted, with the clip's effect stack. */
  private drawLayer(src: CanvasImageSource, sw: number, sh: number, it: TrackItem, f: number, res: number) {
    const lc = this.layerCanvas!;
    const W = lc.width, H = lc.height;
    const c = lc.getContext("2d")!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = "source-over"; c.globalAlpha = 1; c.filter = "none";
    c.clearRect(0, 0, W, H);
    const k = Math.min(W / sw, H / sh);
    let dw = sw * k, dh = sh * k, dx = (W - dw) / 2, dy = (H - dh) / 2;
    if (it.kind === "adjustment") { dw = W; dh = H; dx = 0; dy = 0; }
    const fx = it.effects.filter((e) => e.enabled);
    const v = (e: EffectInstance, key: string, d = 0) => (e.params[key] ? paramAt(it, e.params[key], f) : d);
    let clip = { x: dx, y: dy, w: dw, h: dh };
    const filters: string[] = [];
    let flipH = false, flipV = false;
    const overlays: ((g: CanvasRenderingContext2D) => void)[] = [];
    for (const e of fx) {
      if (e.type === "crop") {
        const l = v(e, "left") / 100, t = v(e, "top") / 100, r = v(e, "right") / 100, b = v(e, "bottom") / 100;
        clip = { x: clip.x + dw * l, y: clip.y + dh * t, w: Math.max(0, clip.w - dw * (l + r)), h: Math.max(0, clip.h - dh * (t + b)) };
      } else if (e.type === "flip") { flipH = v(e, "horizontal") >= 0.5; flipV = v(e, "vertical") >= 0.5; }
      else if (e.type === "bw") filters.push("grayscale(1)");
      else if (e.type === "gaussian-blur") { const s = v(e, "blurriness", 10) / 4 / res; if (s > 0) filters.push(`blur(${s.toFixed(2)}px)`); }
      else if (e.type === "lumetri-lite") {
        const ex = v(e, "exposure"), con = v(e, "contrast"), sat = v(e, "saturation", 100);
        const hi = v(e, "highlights"), sh2 = v(e, "shadows"), wh = v(e, "whites"), bl = v(e, "blacks");
        const bright = Math.pow(2, ex) * (1 + (hi + wh + sh2) / 600) * (1 - bl / 800);
        if (bright !== 1) filters.push(`brightness(${bright.toFixed(3)})`);
        if (con) filters.push(`contrast(${(1 + con / 100).toFixed(3)})`);
        if (sat !== 100) filters.push(`saturate(${(sat / 100).toFixed(3)})`);
        const temp = v(e, "temperature"), tint = v(e, "tint");
        if (temp || tint) overlays.push((g) => {
          g.globalCompositeOperation = "soft-light";
          g.fillStyle = temp >= 0 ? `rgba(255,140,40,${(temp / 160).toFixed(3)})` : `rgba(60,140,255,${(-temp / 160).toFixed(3)})`;
          if (temp) g.fillRect(clip.x, clip.y, clip.w, clip.h);
          g.fillStyle = tint >= 0 ? `rgba(255,60,255,${(tint / 200).toFixed(3)})` : `rgba(60,255,60,${(-tint / 200).toFixed(3)})`;
          if (tint) g.fillRect(clip.x, clip.y, clip.w, clip.h);
        });
        const amt = v(e, "vigAmount");
        if (amt < 0) overlays.push((g) => {
          const mid = v(e, "vigMidpoint", 50) / 100, feather = v(e, "vigFeather", 50) / 100;
          const cx = dx + dw / 2, cy = dy + dh / 2, rad = Math.hypot(dw, dh) / 2;
          const grd = g.createRadialGradient(cx, cy, rad * Math.max(0.05, mid * (1 - feather * 0.8)), cx, cy, rad * (0.6 + mid * 0.6));
          grd.addColorStop(0, "rgba(0,0,0,0)"); grd.addColorStop(1, `rgba(0,0,0,${Math.min(1, -amt / 5).toFixed(3)})`);
          g.globalCompositeOperation = "source-atop"; g.fillStyle = grd; g.fillRect(clip.x, clip.y, clip.w, clip.h);
        });
      }
    }
    c.save();
    c.beginPath(); c.rect(clip.x, clip.y, clip.w, clip.h); c.clip();
    if (flipH || flipV) { c.translate(flipH ? W : 0, flipV ? H : 0); c.scale(flipH ? -1 : 1, flipV ? -1 : 1); }
    c.filter = filters.length ? filters.join(" ") : "none";
    c.drawImage(src, dx, dy, dw, dh);
    c.filter = "none";
    c.setTransform(1, 0, 0, 1, 0, 0);
    for (const o of overlays) o(c);
    c.restore();
  }
}
