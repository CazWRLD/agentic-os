import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { readStep } from "@/lib/step-results";

export const dynamic = "force-dynamic";

/**
 * POST /api/chat/step  { run_id, tool, nth, of, call_id? }  ->  { input?, output? }
 * The full input and result of one tool call, for "Show details" in the work checklist. Read-only, local.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { run_id?: unknown; tool?: unknown; nth?: unknown; of?: unknown; call_id?: unknown };
  if (typeof b.run_id !== "string" || typeof b.tool !== "string" || !Number.isInteger(b.nth) || !Number.isInteger(b.of)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  try {
    return NextResponse.json(readStep(b.run_id, { tool: b.tool, nth: b.nth as number, of: b.of as number, callId: typeof b.call_id === "string" ? b.call_id : undefined }));
  } catch (e) {
    return NextResponse.json({ error: `Couldn't read the session log: ${(e as Error).message}` }, { status: 500 });
  }
}
