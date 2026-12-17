import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { readSpend, SPEND_WINDOWS } from "@/lib/spend";

export const dynamic = "force-dynamic";

/**
 * GET /api/spend?days=7|30|90            the Spend page: totals, daily series, models, top sessions
 * GET /api/spend?days=30&summary=1       just the totals (the sidebar's spend line)
 *
 * Read-only: estimated from the Hermes profile's local session log; nothing is billed or sent.
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const want = Number(req.nextUrl.searchParams.get("days") ?? 30);
  const days = (SPEND_WINDOWS as readonly number[]).includes(want) ? want : 30;
  try {
    const r = readSpend(days);
    if (req.nextUrl.searchParams.get("summary")) {
      return NextResponse.json({ days: r.days, totals: r.totals, updated: r.updated, available: r.available });
    }
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: `Couldn't read the session log: ${(e as Error).message}` }, { status: 500 });
  }
}
