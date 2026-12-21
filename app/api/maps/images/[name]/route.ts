import { readFileSync } from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { IMAGE_TYPE, imagePath } from "@/lib/maps/images";

export const dynamic = "force-dynamic";

/** GET /api/maps/images/<name> → the picture. Names are never reused, so it can be cached for good. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { name } = await params;
  const p = imagePath(name);
  if (!p) return NextResponse.json({ error: "That image isn't on the map." }, { status: 404 });
  return new NextResponse(new Uint8Array(readFileSync(p)), {
    headers: { "content-type": IMAGE_TYPE[name.split(".").pop()!], "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
  });
}
