import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { canUndo, editMap, isMapKind, mapOutline, readMap, undoMap } from "@/lib/maps/store";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ kind: string }> };

/**
 * GET  /api/maps/business                → { map, canUndo }
 * GET  /api/maps/business?rev=12         → { same: true } while revision 12 is still the latest
 * GET  /api/maps/business?as=outline     → plain text for the assistant
 * POST /api/maps/business { ops: [...] } → { map, canUndo }   (all edits land, or none)
 * POST /api/maps/business { undo: true } → { map, canUndo }
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { kind } = await params;
  if (!isMapKind(kind)) return NextResponse.json({ error: "There's no such map." }, { status: 404 });
  try {
    if (req.nextUrl.searchParams.get("as") === "outline") return new NextResponse(mapOutline(kind), { headers: { "content-type": "text/plain; charset=utf-8" } });
    const map = readMap(kind);
    if (req.nextUrl.searchParams.get("rev") === String(map.rev)) return NextResponse.json({ same: true });
    return NextResponse.json({ map, canUndo: canUndo(kind) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { kind } = await params;
  if (!isMapKind(kind)) return NextResponse.json({ error: "There's no such map." }, { status: 404 });
  const body = (await req.json().catch(() => null)) as { ops?: unknown[]; undo?: boolean } | null;
  if (!body?.undo && (!Array.isArray(body?.ops) || !body.ops.length || body.ops.length > 500)) {
    return NextResponse.json({ error: "Send { ops: [...] } with 1 to 500 edits." }, { status: 400 });
  }
  try {
    const map = body.undo ? undoMap(kind) : editMap(kind, body.ops!);
    return NextResponse.json({ map, canUndo: canUndo(kind) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
