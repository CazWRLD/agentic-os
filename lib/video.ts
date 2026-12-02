/**
 * Video breakdown for the Learning Station.
 *
 * For a YouTube (or other yt-dlp supported) link, pulls the title, chapters
 * and the captions with timestamps, without downloading the video. The
 * assistant gets the transcript as context, so it can summarize, chapter,
 * answer questions and comment on what's being said at the moment you're at.
 */

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Cue = { t: number; text: string };
export type VideoInfo = {
  id: string;
  url: string;
  title: string;
  channel?: string;
  duration?: number;
  thumbnail?: string;
  chapters: { start: number; title: string }[];
  transcript: Cue[];
  /** YouTube id, when the station can show the player. */
  youtube?: string;
};

const DIR = join(homedir(), ".hermes", "agentic-os", "learn", "videos");

/** YouTube video id from any of its link shapes, or null. */
export function youtubeId(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^(www|m|music)\./, "");
    if (host === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
    if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (u.pathname === "/watch") return u.searchParams.get("v");
      const m = /^\/(embed|shorts|live|v)\/([\w-]{6,})/.exec(u.pathname);
      return m?.[2] ?? null;
    }
  } catch { /* not a URL */ }
  return null;
}

/** Links the station treats as videos. */
export function isVideoUrl(raw: string): boolean {
  if (youtubeId(raw)) return true;
  try { return /(^|\.)(vimeo\.com|ted\.com|loom\.com|dailymotion\.com)$/.test(new URL(raw).hostname); } catch { return false; }
}

export const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`;
};

function ytdlp(args: string[], cwd: string): Promise<string> {
  const run = (cmd: string, pre: string[]) => new Promise<string>((resolve, reject) =>
    execFile(cmd, [...pre, ...args], { cwd, timeout: 90_000, windowsHide: true, maxBuffer: 32 << 20 },
      (err, out, errOut) => (err && !out ? reject(Object.assign(new Error((errOut || err.message).trim().split("\n").pop() ?? "yt-dlp failed"), { code: (err as NodeJS.ErrnoException).code })) : resolve(out))));
  return run("yt-dlp", []).catch((e: Error & { code?: string }) => {
    if (e.code !== "ENOENT") throw e;
    return run(process.platform === "win32" ? "python" : "python3", ["-m", "yt_dlp"]);
  });
}

const vttTime = (s: string) => {
  const p = s.split(":").map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
};

/** WebVTT → cues. Auto-captions repeat each line as it rolls; keep each line once. */
export function parseVtt(vtt: string): Cue[] {
  const out: Cue[] = [];
  const seen = new Set<string>();
  for (const block of vtt.replace(/\r/g, "").split(/\n\n+/)) {
    const lines = block.split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const t = vttTime(lines[i].split("-->")[0].trim());
    for (const raw of lines.slice(i + 1)) {
      const text = raw.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push({ t, text });
    }
    if (seen.size > 400) { const keep = [...seen].slice(-200); seen.clear(); keep.forEach((k) => seen.add(k)); }
  }
  return out;
}

const inflight = new Map<string, Promise<VideoInfo>>();

export async function videoInfo(url: string): Promise<VideoInfo> {
  const key = (youtubeId(url) ?? url).replace(/[^\w-]/g, "_").slice(0, 80);
  const file = join(DIR, `${key}.json`);
  if (existsSync(file)) {
    try { return JSON.parse(readFileSync(file, "utf8")) as VideoInfo; } catch { /* fetch again */ }
  }
  const running = inflight.get(key);
  if (running) return running;
  const job = (async () => {
    const work = join(DIR, `${key}-work`);
    mkdirSync(work, { recursive: true });
    try {
      const meta = JSON.parse((await ytdlp([
        "--skip-download", "--no-playlist", "--no-warnings",
        "--write-subs", "--write-auto-subs", "--sub-langs", "en.*,en", "--sub-format", "vtt",
        "-o", "v.%(ext)s", "-O", "%(.{id,title,channel,uploader,duration,chapters,thumbnail,webpage_url})j", "--no-simulate", url,
      ], work)).trim().split("\n").pop() ?? "{}") as {
        id?: string; title?: string; channel?: string; uploader?: string; duration?: number; thumbnail?: string; webpage_url?: string;
        chapters?: { start_time: number; title: string }[] | null;
      };
      const subs = readdirSync(work).filter((f) => f.endsWith(".vtt"));
      // Prefer captions a person wrote (en.vtt) over auto ones (en-orig, en-*).
      const pick = subs.find((f) => /\.en\.vtt$/.test(f)) ?? subs[0];
      const info: VideoInfo = {
        id: meta.id ?? key,
        url: meta.webpage_url ?? url,
        title: meta.title ?? url,
        channel: meta.channel ?? meta.uploader,
        duration: meta.duration,
        thumbnail: meta.thumbnail,
        chapters: (meta.chapters ?? []).map((c) => ({ start: Math.floor(c.start_time), title: c.title })),
        transcript: pick ? parseVtt(readFileSync(join(work, pick), "utf8")) : [],
        youtube: youtubeId(url) ?? undefined,
      };
      writeFileSync(file, JSON.stringify(info));
      return info;
    } finally {
      rmSync(work, { recursive: true, force: true });
      inflight.delete(key);
    }
  })();
  inflight.set(key, job);
  return job;
}

/** Transcript as "[m:ss] text" lines, grouped about every 20 seconds, trimmed to fit a prompt. */
export function transcriptText(v: VideoInfo, max = 24_000, from = 0, to = Infinity): string {
  const lines: string[] = [];
  let cur: Cue | null = null;
  for (const c of v.transcript) {
    if (c.t < from || c.t > to) continue;
    if (cur && c.t - cur.t < 20) cur.text += ` ${c.text}`;
    else { if (cur) lines.push(`[${clock(cur.t)}] ${cur.text}`); cur = { ...c }; }
  }
  if (cur) lines.push(`[${clock(cur.t)}] ${cur.text}`);
  const all = lines.join("\n");
  if (all.length <= max) return all;
  // Too long: keep the start and the end, and say what's missing.
  const half = Math.floor(max / 2);
  return `${all.slice(0, half)}\n…(middle of the transcript left out to fit)…\n${all.slice(-half)}`;
}

/** The whole thing as context for the assistant. */
export function forPromptVideo(v: VideoInfo): string {
  const head = [
    `Video: "${v.title}"${v.channel ? ` by ${v.channel}` : ""}${v.duration ? `, ${clock(v.duration)} long` : ""}. ${v.url}`,
    v.chapters.length ? `Chapters:\n${v.chapters.map((c) => `[${clock(c.start)}] ${c.title}`).join("\n")}` : "",
  ].filter(Boolean).join("\n");
  return v.transcript.length
    ? `${head}\nTranscript (timestamps in [m:ss]):\n${transcriptText(v)}`
    : `${head}\nThis video has no captions, so there's no transcript.`;
}
