import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { cleanSettings, readSavedSettings, writeSavedSettings } from "@/lib/saved-settings";

export const dynamic = "force-dynamic";

/**
 * GET  /api/settings   { settings }   what the Save button last wrote; null when nothing is saved yet
 * POST /api/settings   { settings } → { settings }
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ settings: readSavedSettings() });
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { settings?: unknown } | null;
  const settings = cleanSettings(body?.settings);
  if (!settings) return NextResponse.json({ error: "Those settings can't be read." }, { status: 400 });
  try {
    writeSavedSettings(settings);
  } catch (e) {
    return NextResponse.json({ error: `Couldn't write the settings file: ${(e as Error).message}` }, { status: 500 });
  }
  return NextResponse.json({ settings });
}
