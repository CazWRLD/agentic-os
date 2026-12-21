import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { MAX_IMAGE } from "@/lib/maps/images";
import { create, listPolishes } from "@/lib/polish/store";

export const dynamic = "force-dynamic";

/**
 * GET  /api/polish                                   → { polishes }
 * POST /api/polish { title, html | url, note, … }    → { polish }
 * POST /api/polish?title=…&width=…&height=…  (an image's bytes as the body) → { polish }
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try { return NextResponse.json({ polishes: listPolishes() }); } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 500 }); }
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_IMAGE) return NextResponse.json({ error: "That file is over 15 MB." }, { status: 413 });
  try {
    listPolishes(); // so the example is there before the first one of your own
    if (req.headers.get("content-type")?.startsWith("application/json")) return NextResponse.json({ polish: create(await req.json()) });
    const q = Object.fromEntries(req.nextUrl.searchParams);
    return NextResponse.json({ polish: create({ title: q.title, note: q.note, width: q.width, height: q.height, image: Buffer.from(await req.arrayBuffer()) }) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
