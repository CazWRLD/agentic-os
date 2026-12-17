import { readFileSync } from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { MAX_GLB, glbPath, importGlb } from "@/lib/learn3d/store";

export const dynamic = "force-dynamic";

/**
 * GLB files for the Learning Station's 3D models.
 *   GET  /api/learn/model/file/<name>.glb            → the file
 *   POST /api/learn/model/file/<name>.glb?title=…    (raw bytes) → { id, file }: stored, plus a scene around it
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ name: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { name } = await ctx.params;
  const p = glbPath(decodeURIComponent(name));
  if (!p) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(readFileSync(p), { headers: { "content-type": "model/gltf-binary", "cache-control": "private, max-age=3600" } });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ name: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { name } = await ctx.params;
  const size = Number(req.headers.get("content-length") ?? 0);
  if (size > MAX_GLB) return NextResponse.json({ error: "That file is over 64 MB." }, { status: 413 });
  const bytes = new Uint8Array(await req.arrayBuffer());
  const r = importGlb(decodeURIComponent(name), bytes, req.nextUrl.searchParams.get("title") ?? undefined);
  return "error" in r ? NextResponse.json(r, { status: 400 }) : NextResponse.json(r);
}
