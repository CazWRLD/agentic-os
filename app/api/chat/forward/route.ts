import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { forward, type ForwardTarget } from "@/lib/chat-runs";

export const dynamic = "force-dynamic";

/**
 * POST /api/chat/forward { text, note?, title?, from?, target }
 *   target: { kind: "thread" }            a new thread that reports back to Main
 *         | { kind: "project", id }       a new chat inside that project
 *         | { kind: "chat", id }          a thread that exists (queued if it's mid-turn)
 * → { ok, thread_id, queued }
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { text?: string; note?: string; title?: string; from?: string; target?: ForwardTarget };
  const t = b.target;
  if (!t || !["thread", "project", "chat"].includes(t.kind) || (t.kind !== "thread" && typeof (t as { id?: unknown }).id !== "string")) {
    return NextResponse.json({ error: "Pick where to forward it." }, { status: 400 });
  }
  const r = forward({ text: String(b.text ?? ""), note: b.note, title: b.title, from: b.from, target: t });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, thread_id: r.threadId, queued: r.queued });
}
