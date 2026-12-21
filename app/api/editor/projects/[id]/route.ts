import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import type { Project } from "@/lib/editor/model";
import { readProject, saveProject } from "@/lib/editor-server/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = readProject((await ctx.params).id);
  return p ? NextResponse.json({ project: p }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/** PUT {project, autosave?}: write the project file (autosave also rotates 10 backups). */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { project?: Project; autosave?: boolean } | null;
  const p = body?.project;
  if (!p || p.id !== id || p.version !== 1 || !Array.isArray(p.sequences) || !Array.isArray(p.media)) {
    return NextResponse.json({ error: "bad project" }, { status: 400 });
  }
  p.modified = Date.now();
  saveProject(p, !!body?.autosave);
  return NextResponse.json({ ok: true, modified: p.modified });
}
