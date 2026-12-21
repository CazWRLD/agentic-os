import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { deleteThread, leadThreadId, readThread, saveThread } from "@/lib/chats";
import { activeRun, discardTurn, queuedFor } from "@/lib/chat-runs";
import { showVersion } from "@/lib/chat-versions";
import { fillPlans } from "@/lib/step-results";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const t = readThread(id);
  if (t) fillPlans(t.turns);
  return t ? NextResponse.json({ ...t, queued: queuedFor(id) }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/**
 * PATCH { title?, resolved?, version? }: rename a thread, or put it away (and bring it back).
 * `version` { index, was, to }: show version `to` of the edited message at `index`
 * (its text must still be `was`), with the replies that version had. Answers with the turns.
 */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const t = readThread(id);
  if (!t) return NextResponse.json({ error: "not found" }, { status: 404 });
  const b = (await req.json().catch(() => ({}))) as { title?: string; resolved?: boolean; version?: { index?: number; was?: string; to?: number } };
  if (b.version) {
    const { index, was, to } = b.version;
    if (activeRun(id)) return NextResponse.json({ error: "Wait for this reply to finish before switching versions." }, { status: 409 });
    const u = Number.isInteger(index) ? t.turns[index!] : undefined;
    if (!u || u.role !== "user" || u.content !== was) return NextResponse.json({ error: "That message changed since this page loaded. Reopen the chat and try again." }, { status: 409 });
    const turns = Number.isInteger(to) ? showVersion(t.turns, index!, to!) : null;
    if (!turns) return NextResponse.json({ error: "No such version." }, { status: 400 });
    t.turns = turns;
    saveThread(t);
    return NextResponse.json({ ok: true, turns });
  }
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
