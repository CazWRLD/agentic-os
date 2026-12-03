import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { leadThreadId, listThreads } from "@/lib/chats";
import { createProject, listProjects, PROJECTS_HOME } from "@/lib/projects";

export const dynamic = "force-dynamic";

/** GET /api/projects → { projects: [project + chats, last_active], home } */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const threads = listThreads(10_000);
  const projects = listProjects().map((p) => {
    const mine = threads.filter((t) => t.project === p.id);
    return { ...p, chats: mine.length, last_active: Math.max(p.updated, ...mine.map((t) => t.updated)) };
  });
  return NextResponse.json({ projects, home: PROJECTS_HOME, lead: leadThreadId() });
}

/** POST /api/projects { name, brief?, folder? } → { project } (the folder is created if it isn't there). */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { name?: string; brief?: string; folder?: string };
  try {
    return NextResponse.json({ project: createProject({ name: body.name ?? "", brief: body.brief, folder: body.folder }) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
