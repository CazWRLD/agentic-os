import { NextRequest, NextResponse } from "next/server";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";
import { getConfig } from "@/lib/config";
import { clock, transcriptText, videoInfo } from "@/lib/video";

export const dynamic = "force-dynamic";

const FRAMES = join(homedir(), ".hermes", "agentic-os", "learn", "frames");

type Body = {
  mode?: "screen" | "video";
  /** screen: a JPEG data URL of what's on screen. */
  image?: string;
  /** video: the link, where the user is now, and where the last thought was. */
  url?: string;
  at?: number;
  since?: number;
  title?: string;
  recent?: string[];
};

/**
 * POST /api/learn/watch  →  { comment } | { pass: true } | { error }
 *
 * Live commentary for the Learning Station. The page sends what you're
 * watching every so often (a screenshot of the screen you chose to share, or
 * the part of a video you just watched) and gets back one short thought.
 * Screenshots are deleted as soon as the assistant has looked at them.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as Body;
  const agent = getConfig().agent_name || "the assistant";
  const recent = (b.recent ?? []).slice(-4).map((r) => `- ${r.slice(0, 300)}`).join("\n");
  const rules =
    `You are ${agent}, watching along with the user live as their study partner. ` +
    "Give ONE short thought in a natural speaking voice: an insight, a connection to something bigger, a question worth thinking about, or a heads-up on something easy to miss. " +
    "At most two sentences and under 45 words. No markdown, no lists, no preamble like 'I see'. " +
    (recent ? `Don't repeat your earlier thoughts:\n${recent}\n` : "") +
    "If nothing new is worth saying, reply with exactly PASS.";

  let input: string;
  let frame: string | null = null;
  try {
    if (b.mode === "video") {
      if (!b.url) throw new Error("No video.");
      const v = await videoInfo(b.url);
      const at = Math.max(0, b.at ?? 0);
      const from = Math.max(0, Math.min(b.since ?? at - 60, at - 10));
      const part = transcriptText(v, 6000, from - 5, at + 2);
      if (!part.trim()) return NextResponse.json({ pass: true });
      const chapter = [...v.chapters].reverse().find((c) => c.start <= at);
      input =
        `The user is watching "${v.title}"${v.channel ? ` by ${v.channel}` : ""} and is at ${clock(at)}${chapter ? `, in the chapter "${chapter.title}"` : ""}. ` +
        `Here's what was just said:\n${part}\n\nShare one thought on it, for them to hear while they keep watching.`;
    } else {
      const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(b.image ?? "");
      if (!m) throw new Error("No screenshot.");
      const data = Buffer.from(m[2], "base64");
      if (data.length > 4 << 20) throw new Error("Screenshot too big.");
      mkdirSync(FRAMES, { recursive: true });
      frame = join(FRAMES, `screen-${Date.now()}.${m[1] === "jpeg" ? "jpg" : m[1]}`);
      writeFileSync(frame, data);
      input =
        `This is a screenshot of the user's screen right now: ${frame}\n` +
        "Look at it with vision_analyze (that's the only tool to use). " +
        (b.title ? `They have "${b.title}" open in the Learning Station. ` : "") +
        "Then share one thought about what they're looking at, for them to hear while they keep going.";
    }

    const run = await hermes().startRun({ input, instructions: rules });
    let text = "";
    const stop = setTimeout(() => void hermes().stopRun(run.run_id).catch(() => {}), 90_000);
    req.signal.addEventListener("abort", () => void hermes().stopRun(run.run_id).catch(() => {}));
    try {
      for await (const ev of hermes().runEvents(run.run_id)) {
        if (ev.event === "message.delta") text += ev.delta;
        else if (ev.event === "run.completed") { if (!text.trim() && ev.output) text = ev.output; }
        else if (ev.event === "run.failed") throw new Error(ev.error);
      }
    } finally { clearTimeout(stop); }
    const comment = text.replace(/[*_#`>]/g, "").replace(/\s+/g, " ").trim();
    if (!comment || /^PASS\.?$/i.test(comment)) return NextResponse.json({ pass: true });
    return NextResponse.json({ comment: comment.slice(0, 600) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message || "Couldn't get a thought." });
  } finally {
    if (frame) rmSync(frame, { force: true });
  }
}
