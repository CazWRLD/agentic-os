/**
 * Background ffmpeg jobs for the editor: proxy, thumbs, peaks, preview, export. One at a time
 * (single HDD), persisted to editor/jobs.json so a Console restart re-queues unfinished work.
 */
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import type { Project } from "@/lib/editor/model";
import { buildExport, type ExportOpts } from "@/lib/editor/render-graph";
import {
  EDITOR_DIR, dirOf, killTree, newServerId, peaksPath, proxyPath, readMediaRec, runFfmpeg, saveMediaRec, thumbsPath,
} from "./store";

export type JobKind = "proxy" | "thumbs" | "peaks" | "export" | "preview";
export type Job = {
  id: string; kind: JobKind; label: string; status: "queued" | "running" | "done" | "error" | "canceled";
  progress: number; created: number; finished?: number; error?: string;
  mediaId?: string; output?: string; durationSec?: number; pid?: number;
  /** preview cache key and range (frames) */ hash?: string; range?: [number, number];
};

type State = { jobs: Job[]; running: string | null; loaded: boolean };
const G = globalThis as unknown as { __dhEditorJobs?: State };
const st: State = G.__dhEditorJobs ?? (G.__dhEditorJobs = { jobs: [], running: null, loaded: false });
const file = () => join(EDITOR_DIR, "jobs.json");

function persist() {
  mkdirSync(EDITOR_DIR, { recursive: true });
  const keep = st.jobs.slice(-200);
  writeFileSync(`${file()}.tmp`, JSON.stringify(keep, null, 1));
  renameSync(`${file()}.tmp`, file());
}

function load() {
  if (st.loaded) return;
  st.loaded = true;
  try {
    st.jobs = existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as Job[]) : [];
    for (const j of st.jobs) if (j.status === "running") { j.status = "queued"; j.progress = 0; delete j.pid; }
  } catch { st.jobs = []; }
  queueMicrotask(pump);
}

export function listJobs(): Job[] { load(); return st.jobs.slice(-60).reverse(); }
export function getJob(id: string) { load(); return st.jobs.find((j) => j.id === id) ?? null; }

export function enqueue(j: Omit<Job, "id" | "status" | "progress" | "created">, payload?: unknown): Job {
  load();
  const job: Job = { ...j, id: newServerId("j"), status: "queued", progress: 0, created: Date.now() };
  if (payload !== undefined) {
    const d = join(dirOf("jobs"), job.id);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "payload.json"), JSON.stringify(payload));
  }
  st.jobs.push(job);
  persist();
  queueMicrotask(pump);
  return job;
}

export function cancelJob(id: string): boolean {
  const j = getJob(id);
  if (!j || (j.status !== "queued" && j.status !== "running")) return false;
  if (j.pid) killTree(j.pid);
  j.status = "canceled"; j.finished = Date.now();
  if (st.running === id) st.running = null;
  persist();
  queueMicrotask(pump);
  return true;
}

/** Queue proxy, thumbnails and waveform peaks for a newly imported clip. */
export function queueMediaJobs(mediaId: string) {
  const m = readMediaRec(mediaId);
  if (!m) return;
  if (m.hasVideo) enqueue({ kind: "proxy", label: `Proxy: ${m.name}`, mediaId, durationSec: m.durationSec });
  if (m.hasVideo) enqueue({ kind: "thumbs", label: `Thumbnails: ${m.name}`, mediaId, durationSec: m.durationSec });
  if (m.hasAudio) enqueue({ kind: "peaks", label: `Waveform: ${m.name}`, mediaId, durationSec: m.durationSec });
}

function setMedia(id: string, patch: Record<string, unknown>) {
  const m = readMediaRec(id);
  if (m) saveMediaRec({ ...m, ...patch });
}

async function runJob(j: Job): Promise<void> {
  const prog = (sec: number) => { j.progress = j.durationSec ? Math.min(0.99, sec / j.durationSec) : 0; };
  const onPid = (pid: number) => { j.pid = pid; persist(); };
  const m = j.mediaId ? readMediaRec(j.mediaId) : null;
  if (j.kind === "proxy" && m) {
    setMedia(m.id, { proxyStatus: "running" });
    const out = proxyPath(m.id);
    const r = await runFfmpeg(["-hide_banner", "-y", "-nostats", "-progress", "pipe:1", "-i", m.path,
      "-vf", "scale=-2:'trunc(min(540,ih)/2)*2',format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "1", "-bf", "0",
      "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", `${out}.part.mp4`], { onProgress: prog, onPid });
    if (r.code !== 0) { setMedia(m.id, { proxyStatus: "error" }); throw new Error(r.err.trim().split("\n").slice(-2).join(" ")); }
    renameSync(`${out}.part.mp4`, out);
    setMedia(m.id, { proxyStatus: "ready", proxy: out.replace(/\\/g, "/") });
    return;
  }
  if (j.kind === "thumbs" && m) {
    const n = Math.max(1, Math.min(60, Math.round(m.durationSec / 2)));
    const r = await runFfmpeg(["-hide_banner", "-y", "-nostats", "-progress", "pipe:1", "-i", m.path, "-vf", `fps=${n}/${m.durationSec.toFixed(3)},scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=${n}x1`,
      "-frames:v", "1", "-q:v", "5", thumbsPath(m.id)], { onProgress: prog, onPid });
    if (r.code !== 0) throw new Error(r.err.trim().split("\n").slice(-2).join(" "));
    setMedia(m.id, { thumbs: n } as Record<string, unknown>);
    return;
  }
  if (j.kind === "peaks" && m) {
    // 8 kHz mono, min/max per 80 samples = 100 pairs per second, stored as Int8
    const chunks: Buffer[] = [];
    const r = await runFfmpeg(["-hide_banner", "-nostats", "-i", m.path, "-map", "a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"], { onPid, stdout: (b) => chunks.push(b) });
    if (r.code !== 0) throw new Error(r.err.trim().split("\n").slice(-2).join(" "));
    const raw = Buffer.concat(chunks);
    const samples = Math.floor(raw.length / 2);
    const n = Math.ceil(samples / 80);
    const out = Buffer.alloc(n * 2);
    for (let k = 0; k < n; k++) {
      let lo = 0, hi = 0;
      for (let s = k * 80; s < Math.min(samples, k * 80 + 80); s++) { const v = raw.readInt16LE(s * 2); if (v < lo) lo = v; if (v > hi) hi = v; }
      out.writeInt8(Math.round(lo / 258), k * 2); out.writeInt8(Math.round(hi / 258), k * 2 + 1);
    }
    writeFileSync(peaksPath(m.id), out);
    setMedia(m.id, { peaks: 100 } as Record<string, unknown>);
    return;
  }
  if (j.kind === "export" || j.kind === "preview") {
    const d = join(dirOf("jobs"), j.id);
    const { project, opts } = JSON.parse(readFileSync(join(d, "payload.json"), "utf8")) as { project: Project; opts: ExportOpts };
    const plan = buildExport(project, opts);
    j.durationSec = plan.durationSec;
    writeFileSync(join(d, "graph.txt"), plan.graph);
    for (const [k, v] of Object.entries(plan.cmds)) writeFileSync(join(d, k), v);
    const part = opts.output.replace(/(\.\w+)$/, ".part$1");
    const args = [...plan.args]; args[args.length - 1] = part;
    const r = await runFfmpeg(args, { cwd: d, onProgress: prog, onPid });
    if (r.code !== 0) throw new Error(r.err.trim().split("\n").slice(-3).join(" "));
    renameSync(part, opts.output);
    return;
  }
  throw new Error("Nothing to do (media missing?)");
}

async function pump() {
  if (st.running) return;
  const j = st.jobs.find((x) => x.status === "queued");
  if (!j) return;
  st.running = j.id;
  j.status = "running"; j.progress = 0;
  persist();
  try {
    await runJob(j);
    if (j.status === "running") { j.status = "done"; j.progress = 1; }
  } catch (e) {
    if (j.status === "running") { j.status = "error"; j.error = (e as Error).message.slice(0, 400); }
  } finally {
    j.finished = Date.now(); delete j.pid;
    if (st.running === j.id) st.running = null;
    persist();
    queueMicrotask(pump);
  }
}
