/**
 * Video editor storage and ffmpeg plumbing (server only).
 * Everything lives under ~/.hermes/agentic-os/editor/ (override: AGENTIC_OS_EDITOR_DIR):
 *   media/<id>.json      media records (originals are registered in place or copied into media/)
 *   proxies/<id>.mp4     540p all-intra H.264 proxies (instant seek and scrub)
 *   thumbs/<id>.jpg      sprite strip for hover scrub      peaks/<id>.bin  waveform min/max pairs
 *   projects/<id>.dhproj.json + <id>.autosave.N.json        exports/, jobs/<jobId>/
 */
import { homedir } from "node:os";
import { join, resolve, extname, basename, isAbsolute } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, renameSync, unlinkSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import type { MediaRef, Project } from "@/lib/editor/model";
import { rateFromFloat } from "@/lib/editor/model";

export const EDITOR_DIR = process.env.AGENTIC_OS_EDITOR_DIR ?? join(homedir(), ".hermes", "agentic-os", "editor");
export const dirOf = (k: "media" | "proxies" | "thumbs" | "peaks" | "projects" | "exports" | "previews" | "jobs") => {
  const d = join(EDITOR_DIR, k);
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
  return d;
};

export const safeId = (id: string) => /^[a-z0-9][a-z0-9-]{2,63}$/i.test(id);
export const newServerId = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// ---------- binaries ----------
let bins: { ffmpeg: string; ffprobe: string } | null = null;
/** ffmpeg/ffprobe: env override, then PATH, then the WinGet Gyan build (the tray's PATH may not have it). */
export function ffbins() {
  if (bins) return bins;
  const env = process.env.AGENTIC_OS_FFMPEG;
  if (env && existsSync(env)) return (bins = { ffmpeg: env, ffprobe: join(resolve(env, ".."), basename(env).replace("ffmpeg", "ffprobe")) });
  const exe = process.platform === "win32" ? ".exe" : "";
  for (const d of (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":")) {
    if (d && existsSync(join(d, `ffmpeg${exe}`)) && existsSync(join(d, `ffprobe${exe}`))) return (bins = { ffmpeg: join(d, `ffmpeg${exe}`), ffprobe: join(d, `ffprobe${exe}`) });
  }
  const wg = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Microsoft", "WinGet", "Packages");
  try {
    for (const pkg of readdirSync(wg).filter((x) => /ffmpeg/i.test(x))) {
      for (const sub of readdirSync(join(wg, pkg))) {
        const b = join(wg, pkg, sub, "bin");
        if (existsSync(join(b, `ffmpeg${exe}`))) return (bins = { ffmpeg: join(b, `ffmpeg${exe}`), ffprobe: join(b, `ffprobe${exe}`) });
      }
    }
  } catch { /* no winget folder */ }
  return (bins = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" });
}

// ---------- media ----------
export const VIDEO_EXT = [".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mxf", ".mts", ".wav", ".mp3", ".m4a", ".aac", ".flac"];

/** Local-only path check: absolute, not UNC, exists, a supported file. */
export function checkLocalPath(p: string): string | null {
  if (!p || typeof p !== "string") return "No path.";
  if (p.startsWith("\\\\") || p.startsWith("//")) return "Network (UNC) paths aren't allowed.";
  if (!isAbsolute(p)) return "Use a full path, like C:\\Videos\\clip.mp4.";
  if (!existsSync(p) || !statSync(p).isFile()) return "That file doesn't exist.";
  if (!VIDEO_EXT.includes(extname(p).toLowerCase())) return `Unsupported file type ${extname(p) || "(none)"}.`;
  return null;
}

export function probe(path: string): Omit<MediaRef, "id" | "markers"> {
  const r = spawnSync(ffbins().ffprobe, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", path], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
  if (r.status !== 0) throw new Error(`ffprobe couldn't read it: ${(r.stderr || r.error?.message || "").trim().slice(0, 200)}`);
  const j = JSON.parse(r.stdout) as { streams: Record<string, string | number | undefined>[]; format: { duration?: string } };
  const v = j.streams.find((s) => s.codec_type === "video" && s.disposition !== undefined && !(s as { disposition?: { attached_pic?: number } }).disposition?.attached_pic) ?? j.streams.find((s) => s.codec_type === "video");
  const a = j.streams.find((s) => s.codec_type === "audio");
  const dur = parseFloat(String(j.format.duration ?? v?.duration ?? a?.duration ?? "0"));
  if (!(dur > 0)) throw new Error("Couldn't find a duration in that file.");
  const fr = String(v?.avg_frame_rate || v?.r_frame_rate || "30/1").split("/").map(Number);
  const fps = fr[1] ? fr[0] / fr[1] : fr[0] || 30;
  const rate = rateFromFloat(fps > 0 && fps < 300 ? fps : 30);
  return {
    name: basename(path), path: path.replace(/\\/g, "/"), rate,
    durationFrames: Math.round(dur * (rate.num / rate.den)), durationSec: dur,
    width: Number(v?.width ?? 0), height: Number(v?.height ?? 0), hasVideo: !!v, hasAudio: !!a, proxyStatus: v ? "pending" : "ready",
  };
}

const mediaJson = (id: string) => join(dirOf("media"), `${id}.json`);
export function saveMediaRec(m: MediaRef) { writeFileSync(mediaJson(m.id), JSON.stringify(m, null, 2)); }
export function readMediaRec(id: string): MediaRef | null {
  if (!safeId(id) || !existsSync(mediaJson(id))) return null;
  try { return JSON.parse(readFileSync(mediaJson(id), "utf8")) as MediaRef; } catch { return null; }
}
export function listMediaRecs(): MediaRef[] {
  return readdirSync(dirOf("media")).filter((f) => f.endsWith(".json")).map((f) => readMediaRec(f.slice(0, -5))).filter((m): m is MediaRef => !!m);
}

export const proxyPath = (id: string) => join(dirOf("proxies"), `${id}.mp4`);
export const thumbsPath = (id: string) => join(dirOf("thumbs"), `${id}.jpg`);
export const peaksPath = (id: string) => join(dirOf("peaks"), `${id}.bin`);

// ---------- projects ----------
const projFile = (id: string) => join(dirOf("projects"), `${id}.dhproj.json`);
export function saveProject(p: Project, autosave = false) {
  if (!safeId(p.id)) throw new Error("bad project id");
  const body = JSON.stringify(p, null, 1);
  if (autosave) {
    // rotate 10 backups: .autosave.0 is newest
    const d = dirOf("projects");
    for (let k = 9; k >= 0; k--) {
      const f = join(d, `${p.id}.autosave.${k}.json`);
      if (!existsSync(f)) continue;
      if (k === 9) unlinkSync(f); else renameSync(f, join(d, `${p.id}.autosave.${k + 1}.json`));
    }
    writeFileSync(join(d, `${p.id}.autosave.0.json`), body);
  }
  const tmp = `${projFile(p.id)}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, projFile(p.id));
}
export function readProject(id: string): Project | null {
  if (!safeId(id) || !existsSync(projFile(id))) return null;
  try { return JSON.parse(readFileSync(projFile(id), "utf8")) as Project; } catch { return null; }
}
export function listProjects(): { id: string; name: string; modified: number }[] {
  return readdirSync(dirOf("projects")).filter((f) => f.endsWith(".dhproj.json")).map((f) => {
    const p = readProject(f.replace(".dhproj.json", ""));
    return p ? { id: p.id, name: p.name, modified: p.modified } : null;
  }).filter((x): x is { id: string; name: string; modified: number } => !!x).sort((a, b) => b.modified - a.modified);
}

// ---------- spawn helper ----------
export function runFfmpeg(args: string[], opts: { cwd?: string; onProgress?: (outSec: number) => void; onPid?: (pid: number) => void; stdout?: (b: Buffer) => void }) {
  return new Promise<{ code: number; err: string }>((res) => {
    const pr = spawn(ffbins().ffmpeg, args, { cwd: opts.cwd, windowsHide: true });
    if (pr.pid) opts.onPid?.(pr.pid);
    let err = "", buf = "";
    pr.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-4000); });
    pr.stdout.on("data", (d: Buffer) => {
      if (opts.stdout) { opts.stdout(d); return; }
      buf += d.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
      for (const l of lines) { const m = l.match(/^out_time_us=(\d+)/); if (m) opts.onProgress?.(Number(m[1]) / 1e6); }
    });
    pr.on("error", (e) => res({ code: -1, err: e.message }));
    pr.on("close", (code) => res({ code: code ?? -1, err }));
  });
}

export function killTree(pid: number) {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
  else try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
}
