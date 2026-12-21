import { NextRequest, NextResponse } from "next/server";
import { join, extname } from "node:path";
import { writeFileSync } from "node:fs";
import { validateToken } from "@/lib/auth";
import type { MediaRef } from "@/lib/editor/model";
import { checkLocalPath, dirOf, listMediaRecs, newServerId, probe, saveMediaRec, VIDEO_EXT } from "@/lib/editor-server/store";
import { queueMediaJobs } from "@/lib/editor-server/jobs";

export const dynamic = "force-dynamic";

/** GET: every media record (with proxy / thumbnail / waveform status). */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ media: listMediaRecs() });
}

/**
 * POST JSON {path} registers a local file in place (no copy, best for big files on one HDD).
 * POST multipart "file" copies the upload into editor/media/. Both probe it and queue proxy jobs.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    let path: string;
    const id = newServerId("m");
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const form = await req.formData();
      const f = form.get("file");
      if (!f || typeof f === "string") return NextResponse.json({ error: "no file" }, { status: 400 });
      const ext = extname(f.name).toLowerCase();
      if (!VIDEO_EXT.includes(ext)) return NextResponse.json({ error: `Unsupported file type ${ext || "(none)"}.` }, { status: 400 });
      if (f.size > 4 * 1024 * 1024 * 1024) return NextResponse.json({ error: "Over 4 GB: register the file by path instead." }, { status: 413 });
      path = join(dirOf("media"), `${id}${ext}`);
      writeFileSync(path, Buffer.from(await f.arrayBuffer()));
      const m: MediaRef = { id, markers: [], ...probe(path), name: f.name };
      saveMediaRec(m);
      queueMediaJobs(id);
      return NextResponse.json({ media: m });
    }
    const body = (await req.json()) as { path?: string };
    path = String(body.path ?? "").trim().replace(/^"|"$/g, "");
    const bad = checkLocalPath(path);
    if (bad) return NextResponse.json({ error: bad }, { status: 400 });
    const existing = listMediaRecs().find((m) => m.path.toLowerCase() === path.replace(/\\/g, "/").toLowerCase());
    if (existing) return NextResponse.json({ media: existing });
    const m: MediaRef = { id, markers: [], ...probe(path) };
    saveMediaRec(m);
    queueMediaJobs(id);
    return NextResponse.json({ media: m });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
