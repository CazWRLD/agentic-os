import { NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { hermes } from "@/lib/hermes";
import { modelHealth, readBuildStamp } from "@/lib/model-health";

export const dynamic = "force-dynamic";

/**
 * GET /api/health            liveness: answers fast, touches nothing outside the Console
 * GET /api/health?full=1     adds Hermes gateway reachability and model health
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
  return NextResponse.json({
    ...base,
    gateway: {
      running: status.running,
      state: status.gateway_state ?? null,
      active_agents: status.active_agents ?? 0,
    },
    model: modelHealth(),
  });
}
