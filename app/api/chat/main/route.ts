import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { mainThreadId } from "@/lib/chats";

export const dynamic = "force-dynamic";

/** GET /api/chat/main → { id }: Main, the coordinator chat (made the first time it's asked for). */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ id: mainThreadId() });
}
