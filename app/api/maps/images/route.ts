import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { MAX_IMAGE, saveImage } from "@/lib/maps/images";

export const dynamic = "force-dynamic";

/** POST /api/maps/images  (the image's bytes as the body) → { image: "<name>" }, to use in an Idea Map edit. */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_IMAGE) return NextResponse.json({ error: "That image is over 15 MB." }, { status: 413 });
  try {
    return NextResponse.json({ image: saveImage(Buffer.from(await req.arrayBuffer())) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
