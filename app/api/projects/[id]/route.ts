import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { deleteThread, listThreads } from "@/lib/chats";
import { discardTurn } from "@/lib/chat-runs";
import { deleteProject, readProject, updateProject, withMemory } from "@/lib/projects";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/projects/<id> → the project with its memory. */
export async function GET(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try {
    const p = readProject(id);
    return p ? NextResponse.json({ project: withMemory(p) }) : NextResponse.json({ error: "not found" }, { status: 404 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

/** PATCH /api/projects/<id> { name?, brief?, folder?, memory?, archived? } */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Parameters<typeof updateProject>[1];
  try {
    return NextResponse.json({ project: withMemory(updateProject(id, body)) });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg === "project not found" ? 404 : 400 });
  }
}

/**
 * DELETE /api/projects/<id> → removes the project, its memory and its chats
 * (stopping any that are running). The files in its folder stay.
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try {
    for (const t of listThreads(10_000, id)) {
      await discardTurn(t.id);
      deleteThread(t.id);
    }
    return deleteProject(id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
