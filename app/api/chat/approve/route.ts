import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { answerApproval } from "@/lib/chat-runs";
import type { ApprovalChoice } from "@/lib/hermes";

const CHOICES: ApprovalChoice[] = ["once", "session", "always", "deny"];

/**
 * POST /api/chat/approve { thread_id, choice, request_id? }
 * Answer a command the assistant is waiting to run. choice: once | session | always | deny.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { thread_id, choice, request_id } = (await req.json().catch(() => ({}))) as {
    thread_id?: string; choice?: string; request_id?: string;
  };
  if (!thread_id || !/^[\w-]{1,128}$/.test(thread_id)) return NextResponse.json({ error: "thread_id required" }, { status: 400 });
  if (!choice || !CHOICES.includes(choice as ApprovalChoice)) return NextResponse.json({ error: `choice must be one of ${CHOICES.join(", ")}` }, { status: 400 });
  if (request_id !== undefined && (typeof request_id !== "string" || request_id.length > 256)) return NextResponse.json({ error: "bad request_id" }, { status: 400 });
  const r = await answerApproval(thread_id, choice as ApprovalChoice, request_id);
  return NextResponse.json(r, { status: r.ok ? 200 : 409 });
}
