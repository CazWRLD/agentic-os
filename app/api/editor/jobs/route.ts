import { NextRequest, NextResponse } from "next/server";
import { join, isAbsolute } from "node:path";
import { existsSync, statSync } from "node:fs";
import { validateToken } from "@/lib/auth";
import type { Project } from "@/lib/editor/model";
import { activeSequence, sequenceEnd } from "@/lib/editor/model";
import { PRESETS, type PresetId } from "@/lib/editor/render-graph";
import { dirOf } from "@/lib/editor-server/store";
import { enqueue, listJobs } from "@/lib/editor-server/jobs";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ jobs: listJobs() });
}

/**
 * POST {kind:"export", project, preset, useInOut, fileName, folder?}
 * POST {kind:"preview", project, hash}: renders In..Out (or all) at 540p from proxies.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = (await req.json().catch(() => null)) as {
    kind?: string; project?: Project; preset?: PresetId; useInOut?: boolean; fileName?: string; folder?: string; hash?: string;
  } | null;
  const p = b?.project;
  if (!p || p.version !== 1) return NextResponse.json({ error: "bad project" }, { status: 400 });
  const seq = activeSequence(p);
  if (!sequenceEnd(seq)) return NextResponse.json({ error: "The timeline is empty." }, { status: 400 });
  if (b?.kind === "preview") {
    const hash = String(b.hash ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 40) || "preview";
    const output = join(dirOf("previews"), `${hash}.mp4`).replace(/\\/g, "/");
    const inOut = seq.inPoint !== undefined && seq.outPoint !== undefined;
    const range: [number, number] = inOut ? [seq.inPoint!, seq.outPoint! + 1] : [0, sequenceEnd(seq)];
    const job = enqueue({ kind: "preview", label: "Render preview", output, hash, range }, { project: p, opts: { preset: "match", useInOut: inOut, output, useProxy: true, height: 540 } });
    return NextResponse.json({ job });
  }
  const preset = PRESETS.find((x) => x.id === b?.preset);
  if (!preset) return NextResponse.json({ error: "Pick a preset." }, { status: 400 });
  let folder = dirOf("exports");
  if (b?.folder) {
    if (!isAbsolute(b.folder) || b.folder.startsWith("\\\\") || !existsSync(b.folder) || !statSync(b.folder).isDirectory()) {
      return NextResponse.json({ error: "That folder doesn't exist." }, { status: 400 });
    }
    folder = b.folder;
  }
  const base = (String(b?.fileName ?? "").trim() || p.name || "export").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 120);
  let output = join(folder, `${base}.${preset.ext}`);
  for (let k = 2; existsSync(output) && k < 1000; k++) output = join(folder, `${base} (${k}).${preset.ext}`);
  output = output.replace(/\\/g, "/");
  const job = enqueue({ kind: "export", label: `Export: ${base}.${preset.ext}`, output }, { project: p, opts: { preset: preset.id, useInOut: !!b?.useInOut, output } });
  return NextResponse.json({ job });
}
