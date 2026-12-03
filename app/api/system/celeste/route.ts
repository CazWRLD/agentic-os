import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";
import { currentJob, jobRunning, lastUpdateCheck, requestJob, trayAlive, type CelesteAction } from "@/lib/celeste-ops";

export const dynamic = "force-dynamic";

/**
 * GET  /api/system/celeste   { running, tray, job }    Hermes up? tray app up? last/current job
 * POST /api/system/celeste   { action: "check" | "restart" | "update" } → { id }
 *
 * The tray app runs the job (see lib/celeste-ops.ts); this route only asks and reports.
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const status = await hermes().status();
  return NextResponse.json({ running: status.running, tray: trayAlive(), job: currentJob(), update: lastUpdateCheck() });
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  if (action !== "check" && action !== "restart" && action !== "update") {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
  if (!trayAlive()) {
    return NextResponse.json(
      { error: "The Agentic OS app isn't running, and it's what restarts and updates Celeste. Open Agentic OS from the Start menu, then try again." },
      { status: 503 },
    );
  }
  if (jobRunning()) return NextResponse.json({ error: "Something is already running. Wait for it to finish." }, { status: 409 });
  return NextResponse.json({ id: requestJob(action as CelesteAction) });
}
