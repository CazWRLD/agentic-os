/**
 * Media breakdowns: uploaded images/videos live in ~/.hermes/agentic-os/media/
 * as <id>.<ext> plus <id>.json holding metadata and the latest breakdown.
 */
import { homedir } from "node:os";
import { join, extname } from "node:path";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";

export const MEDIA_DIR = process.env.AGENTIC_OS_MEDIA_DIR ?? join(homedir(), ".hermes", "agentic-os", "media");

export type MediaKind = "image" | "video";
export type MediaItem = {
  id: string;
  name: string;
  file: string; // file name inside MEDIA_DIR
  kind: MediaKind;
  mime: string;
  size: number;
  created: number;
  breakdown?: string;
  focus?: string;
  analyzed?: number;
  status?: "idle" | "running" | "done" | "error";
  error?: string;
};

const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"];
const VIDEO_EXT = [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"];
export const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".bmp": "image/bmp", ".mp4": "video/mp4", ".mov": "video/quicktime",
  ".webm": "video/webm", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".m4v": "video/mp4",
};

export function kindFor(name: string): MediaKind | null {
  const e = extname(name).toLowerCase();
  if (IMAGE_EXT.includes(e)) return "image";
  if (VIDEO_EXT.includes(e)) return "video";
  return null;
}

function ensureDir() {
  if (!existsSync(MEDIA_DIR)) mkdirSync(MEDIA_DIR, { recursive: true });
}

const safeId = (id: string) => /^[a-z0-9-]+$/i.test(id);

export function newMediaId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function readMedia(id: string): MediaItem | null {
  if (!safeId(id)) return null;
  const p = join(MEDIA_DIR, `${id}.json`);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, "utf8")) as MediaItem; } catch { return null; }
}

export function saveMedia(item: MediaItem) {
  ensureDir();
  writeFileSync(join(MEDIA_DIR, `${item.id}.json`), JSON.stringify(item, null, 2));
}

export function listMedia(): MediaItem[] {
  ensureDir();
  return readdirSync(MEDIA_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readMedia(f.slice(0, -5)))
    .filter((m): m is MediaItem => !!m)
    .sort((a, b) => b.created - a.created);
}

export function storeUpload(name: string, mime: string, data: Buffer): MediaItem {
  const kind = kindFor(name);
  if (!kind) throw new Error("Only images (png, jpg, gif, webp, bmp) and videos (mp4, mov, webm, mkv, avi) are supported.");
  ensureDir();
  const id = newMediaId();
  const file = `${id}${extname(name).toLowerCase()}`;
  writeFileSync(join(MEDIA_DIR, file), data);
  const item: MediaItem = { id, name, file, kind, mime: mime || MIME[extname(name).toLowerCase()] || "application/octet-stream", size: data.length, created: Date.now(), status: "idle" };
  saveMedia(item);
  return item;
}

export function mediaPath(item: MediaItem) {
  return join(MEDIA_DIR, item.file);
}

export function deleteMedia(id: string) {
  const item = readMedia(id);
  if (!item) return false;
  for (const f of [item.file, `${id}.json`]) {
    try { unlinkSync(join(MEDIA_DIR, f)); } catch { /* already gone */ }
  }
  return true;
}
