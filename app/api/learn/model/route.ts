import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { deleteModel, getModel, listModels, saveModel } from "@/lib/learn3d/store";

export const dynamic = "force-dynamic";

/**
 * Learning Station 3D models.
 *   GET    /api/learn/model             → { builtin, saved, files }
 *   GET    /api/learn/model?id=<id>     → { scene, warnings, builtin } | { error }
 *   POST   /api/learn/model  {scene}    → { id, warnings } | { error }   (validated, then saved)
 *   DELETE /api/learn/model?id=<id>     → { ok }
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json(listModels());
  const m = getModel(id);
  return m ? NextResponse.json(m) : NextResponse.json({ error: `There's no model called "${id}".` }, { status: 404 });
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const text = await req.text();
  if (text.length > 4_000_000) return NextResponse.json({ error: "That model is too big (over 4 MB of JSON)." }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ error: "Send the model as JSON." }, { status: 400 }); }
  const scene = body && typeof body === "object" && "scene" in body ? (body as { scene: unknown }).scene : body;
  const r = saveModel(scene);
  return "error" in r ? NextResponse.json(r, { status: 400 }) : NextResponse.json(r);
}

export async function DELETE(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ ok: deleteModel(req.nextUrl.searchParams.get("id") ?? "") });
}
