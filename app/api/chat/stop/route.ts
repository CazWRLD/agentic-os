import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";

/** POST /api/chat/stop { run_id } — interrupt a running chat turn. */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { run_id } = (await req.json().catch(() => ({}))) as { run_id?: string };
  if (!run_id || !/^[\w-]{1,128}$/.test(run_id)) return NextResponse.json({ error: "run_id required" }, { status: 400 });
  try {
    await hermes().stopRun(run_id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
