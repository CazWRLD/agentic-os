import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { summaries } from "@/lib/chat-runs";

export const dynamic = "force-dynamic";

/** GET /api/chat/runs → { runs: RunSummary[] }: what the assistant is working on, and what it finished in the last hour. */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ runs: summaries() });
}
