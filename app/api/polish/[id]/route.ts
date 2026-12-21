import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { IMAGE_TYPE } from "@/lib/maps/images";
import { addStep, getPolish, outlinePolish, remove, shot, update, withHtml } from "@/lib/polish/store";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
const bad = (e: unknown, status = 400) => NextResponse.json({ error: (e as Error).message }, { status });

/**
 * GET    /api/polish/<id>              → { polish, steps }  with each step's HTML
 * GET    /api/polish/<id>?rev=4        → { same: true } while revision 4 is still the latest
 * GET    /api/polish/<id>?as=outline   → plain text for the assistant;  ?as=shot → the screenshot
 * POST   /api/polish/<id> { step: { name, changes, html }, at? } or { title, width, height } → { polish }
 * DELETE /api/polish/<id>              → moved to the deleted folder
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const p = getPolish((await params).id), q = req.nextUrl.searchParams;
    if (q.get("as") === "outline") return new NextResponse(outlinePolish(p), { headers: { "content-type": "text/plain; charset=utf-8" } });
    if (q.get("as") === "shot") {
      const s = shot(p);
      if (!s) return bad(new Error("This one has no screenshot."), 404);
      return new NextResponse(new Uint8Array(s.bytes), { headers: { "content-type": IMAGE_TYPE[s.ext], "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
    }
    if (q.get("rev") === String(p.rev)) return NextResponse.json({ same: true });
    return NextResponse.json({ polish: p, steps: withHtml(p) });
  } catch (e) { return bad(e, 404); }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { step?: unknown; at?: number; title?: string } | null;
  if (!body) return bad(new Error("Send a step or a new title."));
  try {
    const { id } = await params;
    return NextResponse.json({ polish: body.step ? addStep(id, body.step, body.at) : update(id, body) });
  } catch (e) { return bad(e); }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try { remove((await params).id); return NextResponse.json({ ok: true }); } catch (e) { return bad(e); }
}
