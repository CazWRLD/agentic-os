import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { videoInfo } from "@/lib/video";

export const dynamic = "force-dynamic";

/**
 * GET /api/learn/video?url=…  →  VideoInfo | { error }
 *
 * Title, chapters and timestamped transcript of a video link (YouTube and
 * anything else yt-dlp reads), for the Learning Station's video view.
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = req.nextUrl.searchParams.get("url") ?? "";
  try {
    if (!/^https?:\/\//i.test(url)) throw new Error("Not a video link.");
    return NextResponse.json(await videoInfo(url));
  } catch (e) {
    const msg = (e as Error & { code?: string }).code === "ENOENT"
      ? "yt-dlp isn't installed, so the Console can't read videos yet. Install it with: pip install yt-dlp"
      : (e as Error).message || "Couldn't read that video.";
    return NextResponse.json({ error: msg });
  }
}
