import { NextRequest, NextResponse } from "next/server";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { validateToken } from "@/lib/auth";

/**
 * The habit tracker (scripts/habits.py, state in ~/.hermes/agentic-os/habits.json). Local only.
 *   GET  /api/habits                 everything the Habits page shows (habits, stats, heatmaps, awards, brief lines)
 *   POST /api/habits {action, ...}   add | edit | archive | restore | delete | reorder | log | vacation | settings | due
 */
const SCRIPT = join(process.cwd(), "scripts", "habits.py");
const PYTHON = process.env.AGENTIC_OS_PYTHON || (process.platform === "win32" ? "python" : "python3");
const ACTIONS = new Set(["view", "add", "edit", "archive", "restore", "delete", "reorder", "log", "vacation", "settings", "due"]);

function run(req: object): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const p = spawn(PYTHON, [SCRIPT, "api"], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    let out = "";
    let err = "";
    const timer = setTimeout(() => { p.kill(); reject(new Error("habits timed out")); }, 30_000);
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (err += b));
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error((err || `exit ${code}`).trim().split("\n").pop()));
      try { resolve(JSON.parse(out)); } catch { reject(new Error("habits returned bad JSON")); }
    });
    p.stdin.end(JSON.stringify(req));
  });
}

export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await run({ action: "view" }));
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { action?: string } & Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "bad JSON" }, { status: 400 });
  }
  if (!body.action || !ACTIONS.has(body.action)) return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
  try {
    const out = await run(body);
    return NextResponse.json(out, { status: out.ok === false ? 422 : 200 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
