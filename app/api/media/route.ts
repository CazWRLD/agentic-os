import { NextRequest, NextResponse } from "next/server";
import { readFileSync } from "node:fs";
import { validateToken } from "@/lib/auth";
import { deleteMedia, listMedia, mediaPath, readMedia, storeUpload } from "@/lib/media";

export const dynamic = "force-dynamic";

/** GET /api/media → list; GET /api/media?file=<id> → the raw image/video. */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const fileId = req.nextUrl.searchParams.get("file");
  if (fileId) {
    const item = readMedia(fileId);
    if (!item) return NextResponse.json({ error: "not found" }, { status: 404 });
    try {
      const buf = readFileSync(mediaPath(item));
      return new Response(new Uint8Array(buf), { headers: { "content-type": item.mime, "cache-control": "private, max-age=3600" } });
    } catch {
      return NextResponse.json({ error: "file missing" }, { status: 404 });
    }
  }
  return NextResponse.json({ items: listMedia() });
}

/** POST multipart form with "file" → stores it, returns the item. */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (!f || typeof f === "string") return NextResponse.json({ error: "no file" }, { status: 400 });
    if (f.size > 500 * 1024 * 1024) return NextResponse.json({ error: "File is over 500 MB." }, { status: 413 });
    const item = storeUpload(f.name, f.type, Buffer.from(await f.arrayBuffer()));
    return NextResponse.json({ item, path: mediaPath(item) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id") ?? "";
  return deleteMedia(id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
}
