import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { applyBrain, listBrains, setThreadBrain } from "@/lib/brain-picker";

export const dynamic = "force-dynamic";

/** GET ?thread=<id>: the brains Celeste can use, the global one, and that thread's own choice. */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await listBrains(req.nextUrl.searchParams.get("thread") ?? undefined));
}

/**
 * PATCH { brain } switches the global brain (the Hermes profile's model).
 * PATCH { brain, thread } gives one thread its own brain; brain "" puts it back on the global one.
 */
export async function PATCH(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { brain?: unknown; thread?: unknown };
  if (typeof b.brain !== "string") return NextResponse.json({ error: "Choose a brain." }, { status: 400 });
  const out = typeof b.thread === "string" && b.thread ? await setThreadBrain(b.thread, b.brain) : await applyBrain(b.brain);
  return NextResponse.json(out, { status: out.error ? 400 : 200 });
}
