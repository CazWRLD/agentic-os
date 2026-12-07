import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { hermes } from "@/lib/hermes";

export const dynamic = "force-dynamic";

/**
 * POST /api/autocorrect  { mode: "voice" | "rewrite", text, context?: string[] }
 *   → { text, changes: [{ from, to, why }] }
 *
 * The model side of the Chat composer's writing check (the live underlines are
 * local and never call this):
 *   voice    a dictated message: fix words speech recognition misheard, using
 *            the recent conversation, plus punctuation and capitals. Nothing else.
 *   rewrite  "Fix with <agent>": fix grammar and clarity, keeping meaning and voice.
 *
 * The page shows the result as a diff the user can revert before sending, so
 * nothing changes without them seeing it.
 */

const TIMEOUT_MS = 90_000;
const MAX_TEXT = 4000;

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { mode?: string; text?: string; context?: unknown };
  const mode = body.mode === "rewrite" ? "rewrite" : body.mode === "voice" ? "voice" : null;
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!mode) return NextResponse.json({ error: "mode must be voice or rewrite" }, { status: 400 });
  if (!text) return NextResponse.json({ error: "empty" }, { status: 400 });
  if (text.length > MAX_TEXT) return NextResponse.json({ error: "That's too long to clean up in one go." }, { status: 413 });
  const context = Array.isArray(body.context)
    ? body.context.filter((c): c is string => typeof c === "string").slice(-6).map((c) => c.slice(0, 600))
    : [];

  if (!(await hermes().status()).running) return NextResponse.json({ error: "offline", offline: true }, { status: 503 });

  const agent = getConfig().agent_name || "the assistant";
  const rules = mode === "voice"
    ? `You clean up speech-to-text transcripts. The user dictated a chat message to ${agent}, and the recognizer sometimes mishears words ` +
      `("word on" for "work on", "separation" for "inspiration"). Fix only words that were likely misheard (sound-alikes, wrong word ` +
      `boundaries, names and tech terms from the conversation), plus punctuation and capital letters. Remove stutters and filler like "um" or "uh". ` +
      "Never rephrase, reorder, summarize, shorten, add ideas, change the tone, or answer the message. When a word makes sense as heard, keep it. When unsure, keep it."
    : `You copy-edit a chat message the user is about to send to ${agent}. Fix spelling, grammar and punctuation, and make clumsy wording clearer ` +
      "with the smallest change that works. Keep the meaning, the voice, the casual tone, the line breaks, any code, links and names exactly. " +
      "Don't add anything new, don't answer the message, don't make it formal.";
  const prompt =
    `${rules}\n\nReply with ONE line of JSON and nothing else (no code fences, no tools, no commentary):\n` +
    `{"text": "<the corrected message>", "changes": [{"from": "<original words>", "to": "<new words>", "why": "<under 8 words>"}]}\n` +
    "If nothing needs fixing, return the message unchanged with an empty changes list.\n\n" +
    (context.length ? `Recent conversation, for context only:\n${context.join("\n")}\n\n` : "") +
    `Message to ${mode === "voice" ? "clean up" : "edit"}:\n<<<\n${text}\n>>>`;

  try {
    const reply = await Promise.race([
      hermes().chat(prompt, { systemPrompt: "You are a precise text-cleanup function. Output JSON only. Do not call tools." }),
      new Promise<never>((_, no) => setTimeout(() => no(new Error("timed out")), TIMEOUT_MS)),
    ]);
    const parsed = parse(reply);
    if (!parsed) return NextResponse.json({ error: "The cleanup came back in a shape I couldn't read." }, { status: 502 });
    return NextResponse.json(parsed);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message || "cleanup failed" }, { status: 502 });
  }
}

type Result = { text: string; changes: { from: string; to: string; why: string }[] };

/** The JSON object in the reply (models sometimes wrap it in a fence or a sentence). */
function parse(reply: string): Result | null {
  const s = reply.replace(/```(?:json)?/gi, "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1)) as { text?: unknown; changes?: unknown };
    if (typeof j.text !== "string" || !j.text.trim()) return null;
    const changes = Array.isArray(j.changes)
      ? j.changes.flatMap((c) => {
          const o = c as { from?: unknown; to?: unknown; why?: unknown };
          return typeof o.from === "string" && typeof o.to === "string"
            ? [{ from: o.from, to: o.to, why: typeof o.why === "string" ? o.why.slice(0, 80) : "" }]
            : [];
        }).slice(0, 40)
      : [];
    return { text: j.text.trim(), changes };
  } catch {
    return null;
  }
}
