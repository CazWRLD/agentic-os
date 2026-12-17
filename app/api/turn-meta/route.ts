import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { readTurnMeta } from "@/lib/turn-meta";

export const dynamic = "force-dynamic";

/**
 * POST /api/turn-meta  { ids: ["run_…", …] }  ->  { meta: { run_…: { model, cost, tokens, seconds } } }
 * The model / tokens / cost / time footer under finished replies. Read-only, local.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
  try {
    return NextResponse.json({ meta: readTurnMeta(ids) });
  } catch (e) {
    return NextResponse.json({ meta: {}, error: `Couldn't read the session log: ${(e as Error).message}` });
  }
}
