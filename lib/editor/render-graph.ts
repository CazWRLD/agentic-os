/**
 * Export graph builder: Sequence + media + range -> ffmpeg arguments, a filter graph file and a
 * sendcmd file for animated opacity. Pure (no fs, no spawn) so it can be unit-tested; the job
 * runner writes `graph` and `cmds` next to the output and runs ffmpeg with that folder as cwd.
 *
 * Order per clip follows the documented editing model: standard effects top to bottom, then
 * Motion (scale, rotate, position), then Opacity and blend. Tracks composite V1 upward over black.
 */
import type { EffectInstance, Frames, Project, Sequence, TrackItem } from "./model";
import { activeSequence, fpsOf, sequenceEnd } from "./model";
import { type Layer, audioLayers, fadeAt, paramAt, renderRange, videoLayers } from "./render-plan";

export type PresetId = "h264-1080" | "h264-720" | "match" | "prores" | "wav" | "aac";
export const PRESETS: { id: PresetId; label: string; ext: string; audioOnly?: boolean }[] = [
  { id: "h264-1080", label: "H.264 1080p", ext: "mp4" },
  { id: "h264-720", label: "H.264 720p", ext: "mp4" },
  { id: "match", label: "Match sequence (H.264)", ext: "mp4" },
  { id: "prores", label: "ProRes 422 (archive)", ext: "mov" },
  { id: "wav", label: "Audio only (WAV)", ext: "wav", audioOnly: true },
  { id: "aac", label: "Audio only (AAC)", ext: "m4a", audioOnly: true },
];

export type ExportOpts = {
  preset: PresetId;
  useInOut?: boolean;
  /** Output file name, relative to the job folder (cwd). */
  output: string;
  /** Use proxies instead of originals (render preview). */
  useProxy?: boolean;
  /** Override the output height (render preview at 540p). */
  height?: number;
};

export type ExportPlan = { args: string[]; graph: string; /** sendcmd files by name, one per animated layer. */ cmds: Record<string, string>; durationSec: number; frames: number };

const num = (x: number) => (Math.round(x * 1e6) / 1e6).toString();
const esc = (s: string) => s.replace(/\\/g, "/");

/** Piecewise-linear ffmpeg expression in t for an item param, sampled at keyframes (+ every 4 frames inside eased spans). */
function paramExpr(it: TrackItem, pr: { value: number; keyframes?: { f: number; v: number; interp: string }[] }, offSec: number, fps: number, layerFrom: Frames): string {
  if (!pr.keyframes?.length) return num(pr.value);
  const pts: [number, number][] = [];
  const ks = pr.keyframes;
  for (let k = 0; k < ks.length; k++) {
    const tl = it.start + (ks[k].f - it.srcIn); // timeline frame
    pts.push([tl, ks[k].v]);
    if (k < ks.length - 1 && ks[k].interp !== "linear") {
      const next = it.start + (ks[k + 1].f - it.srcIn);
      for (let f = tl + 4; f < next; f += 4) pts.push([f, paramAt(it, pr as never, f)]);
      if (ks[k].interp === "hold") pts.push([next - 0.001, ks[k].v]);
    }
  }
  const T = (f: number) => (f - layerFrom) / fps + offSec;
  let e = num(pts[pts.length - 1][1]);
  for (let k = pts.length - 2; k >= 0; k--) {
    const [f0, v0] = pts[k], [f1, v1] = pts[k + 1];
    const t0 = T(f0), t1 = T(f1);
    const seg = t1 > t0 ? `${num(v0)}+(${num(v1 - v0)})*(t-${num(t0)})/${num(t1 - t0)}` : num(v1);
    e = `if(lt(t,${num(t1)}),${seg},${e})`;
  }
  return `if(lt(t,${num(T(pts[0][0]))}),${num(pts[0][1])},${e})`;
}

/** ffmpeg filters for one effect (static value at the clip's first frame; v1 doesn't animate effect params in export). */
export function effectFilters(fx: EffectInstance, it: TrackItem): string[] {
  if (!fx.enabled) return [];
  const v = (k: string, d = 0) => (fx.params[k] ? paramAt(it, fx.params[k], it.start) : d);
  switch (fx.type) {
    case "gaussian-blur": { const s = v("blurriness", 10) / 4; return s > 0 ? [`gblur=sigma=${num(s)}`] : []; }
    case "bw": return ["hue=s=0"];
    case "flip": return [...(v("horizontal") >= 0.5 ? ["hflip"] : []), ...(v("vertical") >= 0.5 ? ["vflip"] : [])];
    case "crop": {
      const l = v("left"), t = v("top"), r = v("right"), b = v("bottom");
      if (!(l || t || r || b)) return [];
      // crop to transparent so the frame size (and Motion maths) stays the same
      return [`drawbox=x=0:y=0:w=iw*${num(l / 100)}:h=ih:color=black@0:t=fill:replace=1`,
        `drawbox=x=iw*${num(1 - r / 100)}:y=0:w=iw:h=ih:color=black@0:t=fill:replace=1`,
        `drawbox=x=0:y=0:w=iw:h=ih*${num(t / 100)}:color=black@0:t=fill:replace=1`,
        `drawbox=x=0:y=ih*${num(1 - b / 100)}:w=iw:h=ih:color=black@0:t=fill:replace=1`];
    }
    case "lumetri-lite": {
      const out: string[] = [];
      const temp = v("temperature"), tint = v("tint"), sat = v("saturation", 100), expo = v("exposure"), con = v("contrast");
      const hi = v("highlights"), sh = v("shadows"), wh = v("whites"), bl = v("blacks");
      if (temp || tint) out.push(`colorbalance=rm=${num(temp / 250)}:bm=${num(-temp / 250)}:gm=${num(-tint / 250)}:rh=${num(temp / 400)}:bh=${num(-temp / 400)}`);
      if (expo) out.push(`exposure=exposure=${num(expo)}`);
      if (con || sat !== 100) out.push(`eq=contrast=${num(1 + con / 100)}:saturation=${num(sat / 100)}`);
      if (hi || sh || wh || bl) {
        const p = (x: number, y: number) => `${num(x)}/${num(Math.max(0, Math.min(1, y)))}`;
        out.push(`curves=all='${[p(0, bl / 400), p(0.25, 0.25 + sh / 400), p(0.75, 0.75 + hi / 400), p(1, 1 + wh / 400)].join(" ")}'`);
      }
      const amt = v("vigAmount");
      if (amt < 0) out.push(`vignette=angle=${num(Math.min(1.5, (-amt / 5) * 1.2))}`);
      return out;
    }
    default: return [];
  }
}

/** Build the full ffmpeg invocation. Throws when there is nothing to render. */
export function buildExport(p: Project, o: ExportOpts): ExportPlan {
  const seq: Sequence = activeSequence(p);
  const fps = fpsOf(seq.rate);
  const preset = PRESETS.find((x) => x.id === o.preset);
  if (!preset) throw new Error(`Unknown preset ${o.preset}`);
  const { a, b } = renderRange(seq, !!o.useInOut, sequenceEnd(seq));
  const frames = b - a;
  const dur = frames / fps;
  const W = seq.width, H = seq.height;
  const args: string[] = ["-hide_banner", "-y", "-nostats", "-progress", "pipe:1"];
  const g: string[] = [];
  const cmds: Record<string, string> = {};
  let input = 0;
  const pathOf = (l: Layer) => esc((o.useProxy && l.media?.proxy) || l.media!.path);
  const clip = (l: Layer) => ({ from: Math.max(a, l.from), to: Math.min(b, l.to) });

  // ---------- video ----------
  if (!preset.audioOnly) {
    g.push(`color=c=black:s=${W}x${H}:r=${seq.rate.num}/${seq.rate.den}:d=${num(dur)},format=rgba[b0]`);
    let acc = "b0", n = 0;
    for (const l of videoLayers(p, seq)) {
      const { from, to } = clip(l);
      if (to <= from) continue;
      const it = l.item;
      const off = (from - a) / fps, len = (to - from) / fps;
      const fxs = it.effects.flatMap((fx) => effectFilters(fx, it));
      const op = it.opacity.value;
      const animatedAlpha = !!op.keyframes?.length || l.fades.length > 0;
      const alphaName = `colorchannelmixer@o${n}`;
      const staticAlpha = Math.max(0, Math.min(1, paramAt(it, op, from) / 100));
      const cmd: string[] = [];
      if (animatedAlpha) {
        let last = -1;
        for (let f = from; f < to; f++) {
          const av = Math.max(0, Math.min(1, (paramAt(it, op, f) / 100) * fadeAt(l, f)));
          const r = Math.round(av * 1000) / 1000;
          if (r !== last) { cmd.push(`${num((f - from) / fps)} ${alphaName} aa ${r};`); last = r; }
        }
      }
      if (cmd.length) cmds[`cmds${n}.txt`] = cmd.join("\n") + "\n";
      const alpha = animatedAlpha ? `sendcmd=f=cmds${n}.txt,${alphaName}=aa=1` : staticAlpha < 1 ? `colorchannelmixer=aa=${num(staticAlpha)}` : "";
      const m = it.motion;
      const sExpr = `(${paramExpr(it, m.scale, 0, fps, from)})/100`;
      const rot = paramExpr(it, m.rotation, 0, fps, from);
      const xE = paramExpr(it, m.x, off, fps, from), yE = paramExpr(it, m.y, off, fps, from);
      const axE = paramExpr(it, m.anchorX, off, fps, from), ayE = paramExpr(it, m.anchorY, off, fps, from);
      const sAt = (paramAt(it, m.scale, from) || 100) / 100;
      const scaleAnimated = !!m.scale.keyframes?.length;
      const rotAnimated = !!m.rotation.keyframes?.length || paramAt(it, m.rotation, from) !== 0;
      const geo = [
        `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
        scaleAnimated ? `scale=w='max(2,${W}*${sExpr})':h='max(2,${H}*${sExpr})':eval=frame` : sAt !== 1 ? `scale=${Math.max(2, Math.round(W * sAt))}:${Math.max(2, Math.round(H * sAt))}` : "",
        rotAnimated ? `rotate=a='(${rot})*PI/180':ow='hypot(iw,ih)':oh=ow:c=black@0` : "",
      ].filter(Boolean);
      // overlay position: anchor (in frame coords, scaled) lands on (x, y)
      const ox = `(${xE})-overlay_w/2-((${axE})-${W / 2})*overlay_w/${W}`;
      const oy = `(${yE})-overlay_h/2-((${ayE})-${H / 2})*overlay_h/${H}`;
      const chain: string[] = [];
      if (it.kind === "adjustment") {
        if (!fxs.length) continue;
        g.push(`[${acc}]split[k${n}][j${n}]`);
        g.push(`[j${n}]trim=start=${num(off)}:duration=${num(len)},setpts=PTS-STARTPTS,${fxs.join(",")},format=rgba${alpha ? "," + alpha : ""},setpts=PTS+${num(off)}/TB[l${n}]`);
        g.push(`[k${n}][l${n}]overlay=eof_action=pass:format=auto[b${n + 1}]`);
        acc = `b${n + 1}`; n++;
        continue;
      }
      const srcSec = Math.max(0, (l.srcAt + (from - l.from)) / fps);
      args.push("-ss", num(srcSec), "-t", num(len), "-i", pathOf(l));
      chain.push(`[${input}:v]setpts=PTS-STARTPTS`, `fps=${seq.rate.num}/${seq.rate.den}`, `scale=${W}:${H}:force_original_aspect_ratio=decrease`, "setsar=1", "format=rgba", ...fxs, ...geo);
      if (alpha) chain.push(alpha);
      chain.push(`setpts=PTS+${num(off)}/TB`);
      input++;
      const blend = it.opacity.blend;
      if (blend === "normal") {
        g.push(`${chain.join(",")}[l${n}]`);
        g.push(`[${acc}][l${n}]overlay=x='${ox}':y='${oy}':eval=frame:eof_action=pass:format=auto[b${n + 1}]`);
      } else {
        const mode = { multiply: "multiply", screen: "screen", overlay: "overlay", add: "addition", "soft-light": "softlight" }[blend];
        g.push(`${chain.join(",")}[l${n}]`);
        g.push(`color=c=black@0:s=${W}x${H}:r=${seq.rate.num}/${seq.rate.den}:d=${num(dur)},format=rgba[c${n}]`);
        g.push(`[c${n}][l${n}]overlay=x='${ox}':y='${oy}':eval=frame:eof_action=pass:format=auto,split[ly${n}][lm${n}]`);
        g.push(`[${acc}]split[a${n}][e${n}]`);
        g.push(`[e${n}]format=gbrp[eg${n}];[ly${n}]format=gbrp[lg${n}];[eg${n}][lg${n}]blend=all_mode=${mode},format=rgba[bl${n}]`);
        g.push(`[lm${n}]alphaextract[mk${n}];[bl${n}][mk${n}]alphamerge[bm${n}]`);
        g.push(`[a${n}][bm${n}]overlay=eof_action=pass:format=auto[b${n + 1}]`);
      }
      acc = `b${n + 1}`; n++;
    }
    const outH = o.height ?? (o.preset === "h264-1080" ? 1080 : o.preset === "h264-720" ? 720 : undefined);
    const size = outH && outH !== H ? `,scale=-2:${outH}` : "";
    const pix = o.preset === "prores" ? "yuv422p10le" : "yuv420p";
    g.push(`[${acc}]trim=duration=${num(dur)}${size},format=${pix}[vout]`);
  }

  // ---------- audio ----------
  const alabels: string[] = [];
  for (const l of audioLayers(p, seq)) {
    const { from, to } = clip(l);
    if (to <= from || !l.media?.hasAudio) continue;
    const it = l.item;
    const off = (from - a) / fps, len = (to - from) / fps;
    const srcSec = Math.max(0, (l.srcAt + (from - l.from)) / fps);
    args.push("-ss", num(srcSec), "-t", num(len), "-i", pathOf(l));
    const gain = (it.audio?.gainDb ?? 0) + (l.track.volumeDb ?? 0);
    const vol = it.audio?.volumeDb;
    const pan = Math.max(-1, Math.min(1, ((it.audio ? paramAt(it, it.audio.pan, from) : 0) + (l.track.pan ?? 0)) / 100));
    const f: string[] = [`[${input}:a]asetpts=PTS-STARTPTS`, "aresample=48000", "aformat=sample_fmts=fltp:channel_layouts=stereo"];
    if (gain) f.push(`volume=${num(gain)}dB`);
    if (vol?.keyframes?.length) f.push(`volume='pow(10,(${paramExpr(it, vol, 0, fps, from)})/20)':eval=frame`);
    else if (vol && vol.value) f.push(`volume=${num(vol.value)}dB`);
    if (pan) f.push(`pan=stereo|c0=${num(Math.min(1, 1 - pan))}*c0|c1=${num(Math.min(1, 1 + pan))}*c1`);
    for (const [s, e, x, y] of l.fades) {
      const st = Math.max(0, (s - from) / fps), d = (e - s) / fps;
      if (x < y) f.push(`afade=t=in:st=${num(st)}:d=${num(d)}:curve=qsin`);
      else f.push(`afade=t=out:st=${num(st)}:d=${num(d)}:curve=qsin`);
    }
    const ms = Math.round(off * 1000);
    if (ms > 0) f.push(`adelay=${ms}:all=1`);
    g.push(`${f.join(",")}[a${alabels.length}x]`);
    alabels.push(`[a${alabels.length}x]`);
    input++;
  }
  if (alabels.length) g.push(`${alabels.join("")}amix=inputs=${alabels.length}:normalize=0:duration=longest,apad,atrim=duration=${num(dur)}[aout]`);
  else g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${num(dur)}[aout]`);

  // ---------- output ----------
  args.push("-/filter_complex", "graph.txt");
  if (!preset.audioOnly) args.push("-map", "[vout]");
  args.push("-map", "[aout]");
  switch (o.preset) {
    case "h264-1080": case "h264-720": case "match":
      args.push("-c:v", "libx264", "-preset", o.height ? "veryfast" : "medium", "-crf", o.height ? "23" : "18", "-pix_fmt", "yuv420p", "-profile:v", "high",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:a", "aac", "-b:a", o.height ? "160k" : "320k", "-movflags", "+faststart");
      break;
    case "prores":
      args.push("-c:v", "prores_ks", "-profile:v", "2", "-c:a", "pcm_s16le", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709");
      break;
    case "wav": args.push("-c:a", "pcm_s16le"); break;
    case "aac": args.push("-c:a", "aac", "-b:a", "256k"); break;
  }
  args.push("-t", num(dur), o.output);
  return { args, graph: g.join(";\n"), cmds, durationSec: dur, frames };
}
