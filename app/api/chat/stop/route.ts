import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";
import { stopTurn } from "@/lib/chat-runs";

/**
 * POST /api/chat/stop { thread_id } | { run_id }
 * Stop a chat turn. Leaving the page doesn't stop one; this does.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { run_id, thread_id } = (await req.json().catch(() => ({}))) as { run_id?: string; thread_id?: string };
  try {
    if (thread_id && /^[\w-]{1,128}$/.test(thread_id)) return NextResponse.json({ ok: await stopTurn(thread_id) });
    if (!run_id || !/^[\w-]{1,128}$/.test(run_id)) return NextResponse.json({ error: "thread_id or run_id required" }, { status: 400 });
    await hermes().stopRun(run_id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
