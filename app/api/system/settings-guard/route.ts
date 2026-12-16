import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { acceptConfig, checkConfig, restoreConfig } from "@/lib/config-guard";

export const dynamic = "force-dynamic";

/**
 * GET  /api/system/settings-guard                         is the assistant's settings file whole?
 * POST /api/system/settings-guard { action: "restore" }   put the last good copy back (keeps the current file)
 * POST /api/system/settings-guard { action: "accept" }    the change was on purpose: keep the file as it is
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(checkConfig());
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  if (action !== "restore" && action !== "accept") return NextResponse.json({ error: "unknown action" }, { status: 400 });
  try {
    const out = action === "restore" ? restoreConfig() : acceptConfig();
    return NextResponse.json(out, { status: out.ok ? 200 : 409 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: `Couldn't change the settings file: ${(e as Error).message}` }, { status: 500 });
  }
}
