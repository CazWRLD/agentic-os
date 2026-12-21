import { NextRequest, NextResponse } from "next/server";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { validateToken } from "@/lib/auth";
import { cancelJob, getJob } from "@/lib/editor-server/jobs";

export const dynamic = "force-dynamic";

/** GET: job status. GET ?file=1 streams the finished output (Range supported) for in-app playback. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const j = getJob((await ctx.params).id);
  if (!j) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!req.nextUrl.searchParams.get("file")) return NextResponse.json({ job: j });
  if (j.status !== "done" || !j.output || !existsSync(j.output)) return NextResponse.json({ error: "not ready" }, { status: 404 });
  const size = statSync(j.output).size;
  const type = j.output.endsWith(".wav") ? "audio/wav" : j.output.endsWith(".m4a") ? "audio/mp4" : j.output.endsWith(".mov") ? "video/quicktime" : "video/mp4";
  const mm = (req.headers.get("range") ?? "").match(/bytes=(\d+)-(\d*)/);
  if (mm) {
    const start = parseInt(mm[1], 10);
    const end = mm[2] ? Math.min(size - 1, parseInt(mm[2], 10)) : size - 1;
    if (start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(createReadStream(j.output, { start, end })) as ReadableStream, {
      status: 206, headers: { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
    });
  }
  return new Response(Readable.toWeb(createReadStream(j.output)) as ReadableStream, { headers: { "content-type": type, "accept-ranges": "bytes", "content-length": String(size) } });
}

/** DELETE: cancel a queued or running job. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return cancelJob((await ctx.params).id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not running" }, { status: 409 });
}

/** POST {action:"reveal"}: show the finished file in Explorer. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const j = getJob((await ctx.params).id);
  if (!j?.output || !existsSync(j.output)) return NextResponse.json({ error: "file not found" }, { status: 404 });
  if (process.platform === "win32") spawn("explorer.exe", [`/select,${j.output.replace(/\//g, "\\")}`], { detached: true, stdio: "ignore" }).unref();
  return NextResponse.json({ ok: true });
}
