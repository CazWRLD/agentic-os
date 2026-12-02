import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { pageText } from "@/lib/page-text";

export const dynamic = "force-dynamic";

/**
 * GET /api/learn/page?url=…  →  { url, title, description?, text, words, cut? } | { error }
 *
 * The readable text of a page, for the Learning Station's Reader view. Works
 * for sites that refuse to be shown in a frame, since the server fetches them.
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = req.nextUrl.searchParams.get("url") ?? "";
  try {
    return NextResponse.json(await pageText(url));
  } catch (e) {
    const msg = (e as Error).name === "TimeoutError" ? "The site took too long to answer." : (e as Error).message;
    return NextResponse.json({ error: msg || "Couldn't read that page." }, { status: 200 });
  }
}
