import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { agentView } from "@/lib/agent-browser";

export const dynamic = "force-dynamic";

/** GET /api/chat/agent-view → a screenshot of the assistant's own browser, or { live: false, reason }. */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await agentView(), { headers: { "cache-control": "no-store" } });
}
