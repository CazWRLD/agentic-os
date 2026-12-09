import { spawn } from "node:child_process";
import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { trayAlive } from "@/lib/celeste-ops";
import { join } from "node:path";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (process.platform !== "win32") return NextResponse.json({ error: "Shutdown is only supported on Windows." }, { status: 501 });
  if (!trayAlive()) return NextResponse.json({ error: "Dark Horse is not running." }, { status: 503 });

  const script = join(process.cwd(), "scripts", "agentic_os.py");
  const port = String(getConfig().port);
  const child = spawn(process.env.AGENTIC_OS_PYTHON || "python", [script, "--port", port, "stop", "--all"], {
    cwd: process.cwd(), detached: true, stdio: "ignore", windowsHide: true,
  });
  child.on("error", (error) => console.error("[shutdown] couldn't request shutdown:", error));
  child.unref();
  return NextResponse.json({ ok: true, message: "Shutdown requested. Dark Horse and Hermes are closing." }, { status: 202 });
}
