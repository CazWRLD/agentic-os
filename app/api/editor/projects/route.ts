import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { createProject } from "@/lib/editor/model";
import { listProjects, saveProject } from "@/lib/editor-server/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ projects: listProjects() });
}

/** POST {name} creates a new empty project (one sequence, V1-V3 / A1-A3). */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { name?: string };
  const p = createProject(String(body.name ?? "").trim().slice(0, 80) || "untitled");
  saveProject(p);
  return NextResponse.json({ project: p });
}
