import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { systemChecks, vaultNumbers } from "@/lib/control";

export const dynamic = "force-dynamic";

/** GET /api/control: the Control room's health sweep and vault numbers. Read-only. */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const systems = await systemChecks();
  let vault = null;
  try { vault = vaultNumbers(); } catch { /* vault unreadable: the Vault check already says so */ }
  return NextResponse.json({ at: Date.now(), systems, vault });
}
