import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { readUiSettings, saveUiSettings } from "@/lib/ui-settings-store";

export const dynamic = "force-dynamic";

/**
 * GET  /api/ui-settings                         → { values, saved_at }
 * POST /api/ui-settings { values: {key: str|null} } → { values, saved_at }
 * The Console's own settings, saved on disk so they don't switch back (see lib/ui-settings.ts).
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(readUiSettings());
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { values?: Record<string, unknown> } | null;
  if (!body?.values || typeof body.values !== "object") return NextResponse.json({ error: "values missing" }, { status: 400 });
  const patch: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(body.values)) if (typeof v === "string" || v === null) patch[k] = v;
  try {
    return NextResponse.json(saveUiSettings(patch));
  } catch (e) {
    return NextResponse.json({ error: `could not save: ${(e as Error).message}` }, { status: 500 });
  }
}
