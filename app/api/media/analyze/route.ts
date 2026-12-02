import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";
import { MEDIA_DIR, mediaPath, readMedia, saveMedia } from "@/lib/media";
import { join } from "node:path";

export const dynamic = "force-dynamic";

/**
 * POST /api/media/analyze { id, focus? }
 * Hands the file to Hermes (which has vision + ffmpeg) and streams the
 * breakdown back as NDJSON: {type:"text"|"step"|"done"|"error", ...}.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, focus } = (await req.json().catch(() => ({}))) as { id?: string; focus?: string };
  const item = id ? readMedia(id) : null;
  if (!item) return NextResponse.json({ error: "not found" }, { status: 404 });

  const path = mediaPath(item);
  const framesDir = join(MEDIA_DIR, `${item.id}-frames`);
  const ask = focus?.trim() ? `The user specifically wants to know: ${focus.trim()}\n\n` : "";
  const input =
    item.kind === "image"
      ? `${ask}Break down this image: ${path}\n` +
        "Load it with vision_analyze. Then write a breakdown in markdown with these sections: " +
        "Summary (one or two sentences), What's in it (subjects, objects, setting), Text in the image (transcribe exactly, or 'none'), " +
        "Style and composition (lighting, colors, framing, medium), Details worth noticing, and Recreate it (a ready-to-use image-generation prompt)."
      : `${ask}Break down this video: ${path}\n` +
        `1. Run ffprobe on it for duration, resolution, fps and whether it has audio.\n` +
        `2. Use ffmpeg to pull 6 evenly spaced frames into ${framesDir} (create the folder), then look at each with vision_analyze.\n` +
        "3. If it has audio and a speech-to-text tool is available, transcribe it; otherwise say so.\n" +
        "Then write a breakdown in markdown with sections: Summary, Specs, Timeline (timestamp → what happens), Audio / speech, " +
        "Style and editing (shots, pacing, color, text overlays), and Recreate it (a ready-to-use video-generation prompt).";

  item.status = "running";
  item.focus = focus?.trim() || undefined;
  item.error = undefined;
  saveMedia(item);

  let text = "";
  const stream = new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();
      let open = true;
      let runId: string | null = null;
      const send = (o: unknown) => {
        if (!open) return;
        try { controller.enqueue(enc.encode(JSON.stringify(o) + "\n")); } catch { open = false; }
      };
      req.signal.addEventListener("abort", () => {
        open = false;
        if (runId) void hermes().stopRun(runId).catch(() => {});
      });
      try {
        const run = await hermes().startRun({
          input,
          instructions:
            "You are the media analyst in the Media Lab page of the Agentic OS Console. Markdown renders here. " +
            "Use your tools to actually look at the file; never guess at contents you have not seen. Be concrete and specific.",
        });
        runId = run.run_id;
        for await (const ev of hermes().runEvents(runId)) {
          if (req.signal.aborted) break;
          if (ev.event === "message.delta") { text += ev.delta; send({ type: "text", text: ev.delta }); }
          else if (ev.event === "tool.started") send({ type: "step", tool: (ev.tool ?? ev.tool_name) });
          else if (ev.event === "run.completed") {
            if (!text.trim() && ev.output) { text = ev.output; send({ type: "text", text: ev.output }); }
          } else if (ev.event === "run.failed") throw new Error(ev.error);
        }
        item.breakdown = text;
        item.status = "done";
        item.analyzed = Date.now();
        send({ type: "done" });
      } catch (e) {
        item.status = "error";
        item.error = (e as Error).message;
        if (text) item.breakdown = text;
        send({ type: "error", message: item.error });
      } finally {
        if (req.signal.aborted && item.status === "running") { item.status = text ? "done" : "idle"; item.breakdown = text || item.breakdown; }
        saveMedia(item);
        if (open) try { controller.close(); } catch { /* closed */ }
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-cache" } });
}
