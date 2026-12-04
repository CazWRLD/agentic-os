import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { deleteThread, leadThreadId, readThread, saveThread } from "@/lib/chats";
import { activeRun, discardTurn, queuedFor } from "@/lib/chat-runs";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const t = readThread(id);
  return t ? NextResponse.json({ ...t, queued: queuedFor(id) }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/** PATCH { title?, resolved? }: rename a thread, or put it away (and bring it back). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const t = readThread(id);
  if (!t) return NextResponse.json({ error: "not found" }, { status: 404 });
  const b = (await req.json().catch(() => ({}))) as { title?: string; resolved?: boolean };
  if (typeof b.title === "string" && b.title.trim()) t.title = b.title.replace(/\s+/g, " ").trim().slice(0, 70);
  if (typeof b.resolved === "boolean") {
    if (id === leadThreadId()) return NextResponse.json({ error: "Main can't be put away." }, { status: 400 });
    t.resolved = b.resolved;
  }
  // The live run keeps its own copy of the title for the thread list.
  const live = activeRun(id);
  if (live && b.title) live.title = t.title;
  saveThread(t);
  return NextResponse.json({ ok: true, title: t.title, resolved: !!t.resolved });
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  if (id === leadThreadId()) return NextResponse.json({ error: "Main can't be deleted." }, { status: 400 });
  try {
    await discardTurn(id); // a turn still running in it stops and won't save the chat back
    return deleteThread(id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
