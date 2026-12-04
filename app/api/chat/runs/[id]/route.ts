import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { activeRun, setBackground, streamRun } from "@/lib/chat-runs";

export const dynamic = "force-dynamic";

/**
 * GET /api/chat/runs/<thread id>  → NDJSON of the running turn, replayed from
 * the start, then live. 404 when nothing is running in that chat.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const live = activeRun(id);
  if (!live) return NextResponse.json({ error: "not running" }, { status: 404 });
  // Watching a thread doesn't change whether its turn reports back to Main: you may only be glancing at it.
  return streamRun(req.signal, live);
}

/** PATCH /api/chat/runs/<thread id> { background } → mark a running turn as a background task. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const { background } = (await req.json().catch(() => ({}))) as { background?: boolean };
  setBackground(id, background !== false);
  return NextResponse.json({ ok: true });
}
