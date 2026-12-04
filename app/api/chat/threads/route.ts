import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { listThreads } from "@/lib/chats";
import { activeRun } from "@/lib/chat-runs";

export const dynamic = "force-dynamic";

/**
 * GET /api/chat/threads — newest first.
 * ?project=<id>: that project's chats. ?project=none: general chats only.
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = req.nextUrl.searchParams.get("project");
  // A chat mid-turn reads as working (its file only says the reply is still streaming).
  const threads = listThreads(100, p === null ? undefined : p === "none" ? null : p)
    .map((t) => (activeRun(t.id) ? { ...t, state: "working" as const } : t));
  return NextResponse.json({ threads });
}
