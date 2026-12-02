import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";
import { getConfig } from "@/lib/config";
import { modelErrorMessage, recordModelRun } from "@/lib/model-health";
import { forPrompt, pageText } from "@/lib/page-text";
import { clock, forPromptVideo, isVideoUrl, videoInfo } from "@/lib/video";
import {
  historyFor, newThreadId, readThread, saveThread, titleFrom,
  type ChatPart, type ChatStep, type ChatThread, type ChatTurn,
} from "@/lib/chats";

export const dynamic = "force-dynamic";

/**
 * POST /api/chat  { text, thread_id? }
 *
 * Sends one turn to Hermes as a run and streams what happens, as NDJSON:
 *   { type: "thread", id, title }       which thread the turn landed in
 *   { type: "start", run_id }           the Hermes run (pass to /api/chat/stop)
 *   { type: "text", text }              reply text as it arrives
 *   { type: "step", index, tool, input } a tool call started
 *   { type: "step_done", index, output } that tool call finished
 *   { type: "done", usage? } | { type: "stopped" } | { type: "error", message }
 *
 * The thread is saved before the run starts and again when it ends, so a
 * reload mid-turn still shows the question.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { text?: string; thread_id?: string; learn?: { url?: string; at?: number } };
  const text = body.text?.trim();
  if (!text) return NextResponse.json({ error: "empty" }, { status: 400 });
  const learning = body.learn ? await learningContext(body.learn.url, typeof body.learn.at === "number" ? body.learn.at : undefined) : "";

  let thread: ChatThread | null = body.thread_id ? readThread(body.thread_id) : null;
  if (body.thread_id && !thread) return NextResponse.json({ error: "thread not found" }, { status: 404 });
  const now = Date.now();
  if (!thread) thread = { id: newThreadId(), title: titleFrom(text), created: now, updated: now, turns: [] };

  const history = historyFor(thread);
  thread.turns.push({ role: "user", content: text, at: now });
  const parts: ChatPart[] = [];
  const turn: Extract<ChatTurn, { role: "assistant" }> = { role: "assistant", parts, at: now, status: "streaming" };
  thread.turns.push(turn);
  thread.updated = now;
  saveThread(thread);

  const t = thread;
  const agent = getConfig().agent_name || "your assistant";
  let runId: string | null = null;

  const appendText = (s: string) => {
    const last = parts[parts.length - 1];
    if (last?.kind === "text") last.text += s;
    else parts.push({ kind: "text", text: s });
  };
  const steps: ChatStep[] = [];

  const stream = new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();
      let open = true;
      const send = (o: unknown) => {
        if (!open) return;
        try { controller.enqueue(enc.encode(JSON.stringify(o) + "\n")); } catch { open = false; }
      };
      // The browser closing the stream (Stop, navigation) stops the Hermes run too.
      req.signal.addEventListener("abort", () => {
        open = false;
        if (runId) void hermes().stopRun(runId).catch(() => {});
        // Save the stop now; the event loop below may take a moment to wind down.
        if (turn.status === "streaming") {
          turn.status = "stopped";
          t.updated = Date.now();
          try { saveThread(t); } catch { /* saved again in finally */ }
        }
      });

      send({ type: "thread", id: t.id, title: t.title });
      try {
        const run = await hermes().startRun({
          input: text,
          conversationHistory: history,
          instructions:
            `You are ${agent}, talking with the user in the Chat page of the Agentic OS Console. ` +
            "Markdown renders here: use headings, lists, tables and fenced code where they help. " +
            "The page has a browser panel beside the chat. Any http(s) link you write can be opened there, " +
            "and pages you visit with your browser tools show up there as tabs. " +
            "The user watches your work live and sees your todo_list as a checklist, the way a coding agent shows its plan. " +
            "So whenever a request has two or more separate parts, or will take more than a couple of tool calls, your FIRST tool call is todo_list " +
            "with one plain-language item per part (under ten words each, no jargon). Work through the items one at a time: set an item " +
            "in_progress before you start it and completed as soon as it is done, so the checklist ticks off as you go. " +
            "Skip the plan only for a quick question or a single action." +
            learning,
        });
        runId = run.run_id;
        send({ type: "start", run_id: runId });

        for await (const ev of hermes().runEvents(runId)) {
          if (req.signal.aborted) break;
          if (ev.event === "message.delta") {
            appendText(ev.delta);
            send({ type: "text", text: ev.delta });
          } else if (ev.event === "tool.started") {
            const step: ChatStep = { tool: ev.tool ?? ev.tool_name ?? "tool", input: ev.preview, status: "running", started: Date.now() };
            steps.push(step);
            parts.push({ kind: "step", step });
            send({ type: "step", index: steps.length - 1, tool: step.tool, input: step.input });
          } else if (ev.event === "tool.completed") {
            // Hermes doesn't tag completions with an id: close the oldest open call of that tool.
            const name = ev.tool ?? ev.tool_name ?? "tool";
            const i = steps.findIndex((s) => s.status === "running" && s.tool === name);
            if (i >= 0) {
              steps[i].status = "done";
              steps[i].output = ev.preview;
              steps[i].ended = Date.now();
              send({ type: "step_done", index: i, output: ev.preview });
            }
          } else if (ev.event === "run.completed") {
            // Some runs send the whole answer only here.
            const said = parts.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text).join("");
            if (!said.trim() && ev.output) { appendText(ev.output); send({ type: "text", text: ev.output }); }
            if (!said.trim() && !ev.output && steps.length === 0) {
              // A provider that fails quietly ends the run "completed" with nothing in it.
              turn.status = "error";
              turn.error = modelErrorMessage("");
              recordModelRun(false, "empty reply");
              send({ type: "error", message: turn.error });
              continue;
            }
            turn.status = "done";
            turn.usage = ev.usage ? { input_tokens: ev.usage.input_tokens, output_tokens: ev.usage.output_tokens } : undefined;
            recordModelRun(true);
            send({ type: "done", usage: turn.usage });
          } else if (ev.event === "run.failed") {
            if (req.signal.aborted) { turn.status = "stopped"; continue; }
            // Unfinished turns (iteration budget, partial) fail without an `error`: keep their text.
            const extra = ev as { output?: string; turn_exit_reason?: string };
            const said = parts.some((p) => p.kind === "text" && p.text.trim());
            if (!said && extra.output) { appendText(extra.output); send({ type: "text", text: extra.output }); }
            const raw = ev.error || extra.turn_exit_reason || "";
            turn.status = "error";
            turn.error = ev.error ? modelErrorMessage(raw) : `The run stopped before finishing${raw ? ` (${raw})` : ""}.`;
            if (ev.error) recordModelRun(false, raw);
            send({ type: "error", message: turn.error });
          }
        }
        if (turn.status === "streaming") turn.status = req.signal.aborted ? "stopped" : "done";
        if (turn.status === "stopped") send({ type: "stopped" });
      } catch (e) {
        turn.status = req.signal.aborted ? "stopped" : "error";
        if (turn.status === "error") {
          turn.error = modelErrorMessage((e as Error).message);
          recordModelRun(false, (e as Error).message);
          send({ type: "error", message: turn.error });
        }
      } finally {
        for (const s of steps) if (s.status === "running") { s.status = "done"; s.ended = Date.now(); }
        t.updated = Date.now();
        try { saveThread(t); } catch { /* the reply still reached the page */ }
        if (open) try { controller.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson", "cache-control": "no-cache", "x-content-type-options": "nosniff" },
  });
}

/**
 * Learning Station: the user and the assistant browse and learn together.
 * The page open in the browser panel goes along as context, so the assistant
 * reads what the user is reading.
 */
async function learningContext(url?: string, at?: number): Promise<string> {
  let s =
    "\n\nLEARNING STATION is on: the user is browsing the web beside this chat to learn something, with you as their study partner. " +
    "Teach like a sharp tutor: plain words first, then the detail; tie new ideas to what they already said; use short examples. " +
    "When they ask you to quiz them, ask ONE question at a time (multiple choice or short answer), wait for their answer, say whether it's right and why, then ask the next; " +
    "keep score and finish after about five questions with what to review. " +
    "When a good next page would help, give its full https link: links open as tabs in the browser beside the chat. " +
    "The user saves notes to their Memory from the station, so when they ask for notes, write clean markdown notes they can keep. " +
    "Lines that start with \"> \" in their message are text they highlighted on the page.";
  if (!url) return `${s}\nNo page is open yet: help them pick where to start and give links.`;
  if (isVideoUrl(url)) {
    try {
      const v = await videoInfo(url);
      return s +
        "\n\nA video is open beside the chat, and its transcript is below, so you don't need to fetch it. \"This video\" means this one. " +
        "When you break it down, give a chaptered summary with [m:ss] timestamps, the key points, and what to take away. Cite timestamps when you answer questions. " +
        "If you need to see the picture, you can download it with yt-dlp and pull frames with ffmpeg." +
        (at !== undefined ? ` The user is at ${clock(at)} in the video right now.` : "") +
        `\n<video>\n${forPromptVideo(v)}\n</video>`;
    } catch (e) {
      return `${s}\n\nThe video open beside the chat is ${url}, but the Console couldn't read its transcript (${(e as Error).message}).`;
    }
  }
  try {
    const p = await pageText(url);
    s += `\n\nThe page open beside the chat right now: "${p.title}" (${p.url}). ` +
      "Its text is below, so you don't need to fetch it again; use your browser tools only to go deeper or follow links. " +
      `"This page" means this one.\n<page>\n${forPrompt(p)}\n</page>`;
  } catch (e) {
    s += `\n\nThe page open beside the chat right now is ${url}, but the Console couldn't read it (${(e as Error).message}). Open it with your browser tools if you need its text.`;
  }
  return s;
}
