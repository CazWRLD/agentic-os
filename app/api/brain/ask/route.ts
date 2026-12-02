import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";
import { modelErrorMessage, recordModelRun } from "@/lib/model-health";
import { historyFor, newThreadId, readThread, saveThread, titleFrom, type ChatThread } from "@/lib/chats";

export const dynamic = "force-dynamic";

/**
 * POST /api/brain/ask  { text, thread_id? }  →  { reply, thread_id }
 *
 * The voice dock's turn (the small text box on the Brain view and every page
 * but Chat). It shares the Chat page's threads: the turn is added to the
 * given chat thread (or a new one), Hermes gets that thread's history, and the
 * Chat page shows the exchange. Replies stay short since they are spoken.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { text?: string; thread_id?: string };
  const text = body.text?.trim();
  if (!text) return NextResponse.json({ error: "empty" }, { status: 400 });

  // A thread that was deleted meanwhile just starts a new one.
  const now = Date.now();
  const thread: ChatThread =
    (body.thread_id && /^[\w-]{1,64}$/.test(body.thread_id) ? readThread(body.thread_id) : null) ??
    { id: newThreadId(), title: titleFrom(text), created: now, updated: now, turns: [] };

  const history = historyFor(thread);
  thread.turns.push({ role: "user", content: text, at: now });
  thread.updated = now;
  saveThread(thread);

  try {
    const reply = await hermes().chat(text, {
      history,
      systemPrompt:
        "You are being addressed from the voice dock of the Agentic OS Console (the Brain view's text box). " +
        "This is the same conversation as the Chat page. " +
        "Reply in one to three short plain-text sentences, no markdown, since the reply is spoken aloud. " +
        "For 'reverse engineer <site>' requests, use the teardown skill; its live progress shows on screen.",
    });
    // A provider that fails quietly streams nothing back: say so instead of a blank reply.
    if (!reply) throw new Error("");
    thread.turns.push({ role: "assistant", parts: [{ kind: "text", text: reply }], at: Date.now(), status: "done" });
    thread.updated = Date.now();
    saveThread(thread);
    recordModelRun(true);
    return NextResponse.json({ reply, thread_id: thread.id });
  } catch (e) {
    const raw = (e as Error).message;
    recordModelRun(false, raw || "empty reply");
    const message = modelErrorMessage(raw);
    thread.turns.push({ role: "assistant", parts: [], at: Date.now(), status: "error", error: message });
    thread.updated = Date.now();
    try { saveThread(thread); } catch { /* the error still reaches the dock */ }
    return NextResponse.json({ error: message, thread_id: thread.id }, { status: 502 });
  }
}
