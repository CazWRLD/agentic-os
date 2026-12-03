import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { listThreads } from "@/lib/chats";

export const dynamic = "force-dynamic";

/**
 * GET /api/chat/threads — newest first.
 * ?project=<id>: that project's chats. ?project=none: general chats only.
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = req.nextUrl.searchParams.get("project");
  return NextResponse.json({ threads: listThreads(100, p === null ? undefined : p === "none" ? null : p) });
}
