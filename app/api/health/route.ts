import { NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { hermes } from "@/lib/hermes";
import { pendingOutbox } from "@/lib/chat-runs";
import { modelHealth, readBuildStamp } from "@/lib/model-health";
import { checkConfig } from "@/lib/config-guard";
import { currentJob } from "@/lib/celeste-ops";

export const dynamic = "force-dynamic";

/**
 * GET /api/health            liveness: answers fast, touches nothing outside the Console
 * GET /api/health?full=1     adds Hermes gateway reachability, model health and whether the
 *                            assistant's settings file is whole
 *
 * The desktop app's supervisor (scripts/agentic_os.py) polls the plain form to
 * decide when to restart the Console, and reads `build` to tell a stale build
 * from a current one. The system banner polls the full form.
 */
export async function GET(req: NextRequest) {
  const base = {
    ok: true,
    name: "agentic-os-console",
    version: process.env.npm_package_version ?? "0.1.0",
    vault: getConfig().vault_path,
    pid: process.pid,
    uptime_s: Math.round(process.uptime()),
    build: readBuildStamp(),
  };
  if (!req.nextUrl.searchParams.get("full")) return NextResponse.json(base);

  const status = await hermes().status();
  const job = currentJob();
  return NextResponse.json({
    ...base,
    outbox: pendingOutbox().length,
    gateway: {
      running: status.running,
      state: status.gateway_state ?? null,
      active_agents: status.active_agents ?? 0,
    },
    model: modelHealth(),
    settings: checkConfig(), // also takes a dated copy when the file changed and is whole
    celeste_job: job ? { action: job.action, state: job.state, step: job.steps?.at(-1)?.name } : null,
  });
}
