import { NextRequest, NextResponse } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getOrCreateToken, validateToken } from "@/lib/auth";

/**
 * The floating orb's line to its window controller (scripts/orb.py).
 *
 * The controller runs beside the desktop app, owns the orb window (shape, position,
 * always-on-top, fade) and folds the OS window in and out of the taskbar. It listens on
 * a local port it writes to ~/.hermes/agentic-os/orb-<console port>.json. This route only
 * forwards: GET is the page's long-poll for state, POST is a command.
 */
export const dynamic = "force-dynamic";

function controller(req: NextRequest): string | null {
  const port = req.nextUrl.port || "18443";
  const f = join(homedir(), ".hermes", "agentic-os", `orb-${port}.json`);
  if (!existsSync(f)) return null;
  try {
    const { port: p } = JSON.parse(readFileSync(f, "utf8")) as { port?: number };
    return p ? `http://127.0.0.1:${p}` : null;
  } catch {
    return null;
  }
}

async function forward(req: NextRequest, path: string, init?: RequestInit) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const base = controller(req);
  if (!base) return NextResponse.json({ running: false }, { status: 503 });
  try {
    const r = await fetch(base + path, {
      ...init,
      cache: "no-store",
      headers: { "content-type": "application/json", "x-aos-token": getOrCreateToken() },
      signal: AbortSignal.timeout(25_000),
    });
    const data = await r.json().catch(() => ({}));
    return NextResponse.json({ running: r.ok, ...data }, { status: r.ok ? 200 : 502 });
  } catch {
    return NextResponse.json({ running: false }, { status: 503 });
  }
}

export async function GET(req: NextRequest) {
  return forward(req, "/state" + (req.nextUrl.search || ""));
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  return forward(req, "/cmd", { method: "POST", body: body || "{}" });
}
