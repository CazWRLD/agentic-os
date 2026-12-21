import { NextRequest, NextResponse } from "next/server";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { validateToken } from "@/lib/auth";
import { peaksPath, proxyPath, readMediaRec, thumbsPath } from "@/lib/editor-server/store";
import { queueMediaJobs } from "@/lib/editor-server/jobs";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".jpg": "image/jpeg", ".bin": "application/octet-stream",
};

/**
 * GET ?kind=proxy|original|thumbs|peaks. Answers HTTP Range with 206 so <video> can seek.
 * `kind=proxy` falls back to the original until the proxy is ready.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const m = readMediaRec(id);
  if (!m) return NextResponse.json({ error: "not found" }, { status: 404 });
  const kind = req.nextUrl.searchParams.get("kind") ?? "proxy";
  let file = m.path;
  if (kind === "proxy" && existsSync(proxyPath(id))) file = proxyPath(id);
  else if (kind === "thumbs") file = thumbsPath(id);
  else if (kind === "peaks") file = peaksPath(id);
  if (!existsSync(file)) return NextResponse.json({ error: "not ready" }, { status: 404 });
  const size = statSync(file).size;
  const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.get("range");
  const headers: Record<string, string> = { "content-type": type, "accept-ranges": "bytes", "cache-control": "private, max-age=60" };
  if (range) {
    const mm = range.match(/bytes=(\d*)-(\d*)/);
    let start = mm?.[1] ? parseInt(mm[1], 10) : NaN;
    let end = mm?.[2] ? parseInt(mm[2], 10) : NaN;
    if (Number.isNaN(start)) { start = Math.max(0, size - (Number.isNaN(end) ? 0 : end)); end = size - 1; }
    if (Number.isNaN(end) || end >= size) end = size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
    return new Response(stream, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  const stream = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(stream, { status: 200, headers: { ...headers, "content-length": String(size) } });
}

/** POST {action:"rebuild"} re-queues proxy/thumbs/peaks. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  if (!readMediaRec(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  queueMediaJobs(id);
  return NextResponse.json({ ok: true });
}
