import { NextRequest, NextResponse } from "next/server";
import { threadRoute } from "@/lib/brain-picker";
import { validateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { forPrompt, pageText } from "@/lib/page-text";
import { clock, forPromptVideo, isVideoUrl, videoInfo } from "@/lib/video";
import { startTurn, streamRun } from "@/lib/chat-runs";
import { hermes } from "@/lib/hermes";
import { PANEL_SHOT_NOTE, panelShot } from "@/lib/panel-shot";
import { MODEL_HINT, modelGuide } from "@/lib/learn3d/guide";
import { mapsHint } from "@/lib/maps/guide";
import { polishHint } from "@/lib/polish/guide";
import { getModel } from "@/lib/learn3d/store";
import { describeScene } from "@/lib/learn3d/scene";

export const dynamic = "force-dynamic";

/**
 * POST /api/chat  { text, thread_id?, learn?, project?, queue?, image? }
 *
 * `image`: a screenshot of the browser panel as the user sees it (a data:image URL,
 * ~1280px JPEG). It goes to the model as a native image part with this one message
 * and is never saved with the chat (lib/panel-shot.ts).
 *
 * `queue`: the chat is mid-turn, so run this as soon as that turn ends. The
 * answer is then JSON { queued: true, thread_id, position } instead of a stream.
 *
 * `edit` { index, was }: replace your message at `index` (its text must still
 * be `was`) with `text` and answer it fresh; the old message and what followed
 * it are kept as an earlier version (lib/chat-versions.ts).
 *
 * `project` starts a new chat inside that project (lib/projects.ts): its turns
 * carry the project's brief, working folder and memory.
 *
 * Starts one turn as a Hermes run that the server owns (lib/chat-runs.ts) and
 * streams what happens, as NDJSON:
 *   { type: "thread", id, title }       which thread the turn landed in
 *   { type: "start", run_id }           the Hermes run (pass to /api/chat/stop)
 *   { type: "text", text }              reply text as it arrives
 *   { type: "step", index, tool, input } a tool call started
 *   { type: "step_done", index, output } that tool call finished
 *   { type: "done", usage? } | { type: "stopped" } | { type: "error", message }
 *
 * The thread is saved before the run starts, every few seconds while it
 * runs, and when it ends. A page that comes back mid-turn re-attaches with
 * GET /api/chat/runs/<thread id>.
 */
export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { text?: string; thread_id?: string; background?: boolean; learn?: { url?: string; at?: number; model?: { id?: string; part?: string | null; step?: number | null } }; project?: string; from?: "projects"; queue?: boolean; edit?: { index?: number; was?: string }; image?: string; queue_offline?: boolean };
  const text = body.text?.trim();
  if (!text) return NextResponse.json({ error: "empty" }, { status: 400 });
  // Editing a message you sent: it replaces the message at that index and the reply starts fresh from there.
  const edit = body.edit && Number.isInteger(body.edit.index) && typeof body.edit.was === "string" ? { index: body.edit.index as number, was: body.edit.was } : undefined;
  if (body.edit && !edit) return NextResponse.json({ error: "bad edit" }, { status: 400 });
  const learning = body.learn ? await learningContext(body.learn.url, typeof body.learn.at === "number" ? body.learn.at : undefined) + modelGuide() + modelContext(body.learn.model) : "";
  const agent = getConfig().agent_name || "your assistant";
  // The panel's screenshot goes with a new message only (an edit replays text, not an old picture).
  const image = !edit ? panelShot(body.image) : null;
  if (body.image && !edit && !image) return NextResponse.json({ error: "That screenshot is too big or not an image." }, { status: 400 });

  const instructions =
      (body.from === "projects"
        ? `You are ${agent}, talking with the user in one pane of the Projects page of Dark Horse, where they watch two or three projects side by side. ` +
          "Markdown renders here: use headings, lists, tables and fenced code where they help. The pane is narrow, so keep replies tight and tables small. " +
          "Links you write open in a new browser tab. "
        : `You are ${agent}, talking with the user in the Chat page of Dark Horse. ` +
          "Markdown renders here: use headings, lists, tables and fenced code where they help. " +
          "The page has a browser panel beside the chat. Any http(s) link you write can be opened there, " +
          "and pages you visit with your browser tools show up there as tabs." + (body.learn ? " " : MODEL_HINT + mapsHint() + polishHint() + " ")) +
      "The user watches your work live and sees your todo_list as a checklist, the way a coding agent shows its plan. " +
      "So whenever a request has two or more separate parts, or will take more than a couple of tool calls, your FIRST tool call is todo_list " +
      "with one plain-language item per part (under ten words each, no jargon). Work through the items one at a time: set an item " +
      "in_progress before you start it and completed as soon as it is done, so the checklist ticks off as you go. " +
      "Before your final reply, update the list once more so every item you finished is completed. " +
      "Skip the plan only for a quick question or a single action. " +
      "You work in several chats at once: Main, where the user talks to you as their coordinator, and threads, each doing one piece of work on its own. " +
      "Your work keeps going when they leave the page, and they can send more messages while you work (they run right after the current turn). " +
      "When you use your own browser, the user watches it live in the panel beside the chat, so browse with purpose: " +
      "go straight to the most specific address (a search results URL such as https://www.youtube.com/results?search_query=… " +
      "or https://duckduckgo.com/?q=…, or the exact page) instead of clicking through home pages, and do each page in as few browser calls as you can. " +
      "Your browser isn't signed in to the user's accounts, so home feeds can be empty: search instead. " +
      "If a page is blocked, empty or wants a sign-in, say so in a sentence and offer the next step rather than trying page after page. " +
      "When the user only asks you to open a page, open it, leave it on screen, and reply with one or two sentences on what's there. " +
      "Your browser is headless, so the user can't hear anything it plays: to play or watch a video, find it (a search is enough) and put its " +
      "full link (https://www.youtube.com/watch?v=…) in your reply. It opens in a player beside the chat with sound. Never wait out ads or press play in your own browser." +
      (body.background ? " This one is a background task: the user isn't watching, so finish it fully on your own and end with a short summary of what you did." : "") +
      learning +
      (image ? PANEL_SHOT_NOTE : "");
  // Hermes is down: a plain message (when the page asks for it) waits on disk and goes out once it's back.
  if (!(await hermes().status()).running) {
    if (!body.queue_offline || edit || body.project || body.from === "projects") return NextResponse.json({ error: "Hermes is offline. Try again once it reconnects.", offline: true }, { status: 503 });
    // The screenshot isn't kept on disk, so its note doesn't go along either.
    const queued = startTurn({ text, threadId: body.thread_id, instructions: image ? instructions.slice(0, -PANEL_SHOT_NOTE.length) : instructions, background: body.background, outbox: true });
    if (!queued.ok) return NextResponse.json({ error: queued.error }, { status: queued.status });
    if (!queued.queued) return NextResponse.json({ error: "Could not queue the message." }, { status: 500 });
    return NextResponse.json({ queued: true, offline: true, thread_id: queued.threadId, position: queued.position });
  }
  const route = threadRoute(body.thread_id);
  const started = startTurn({
    text,
    threadId: body.thread_id,
    model: route?.model,
    provider: route?.provider,
    background: body.background,
    queue: edit ? false : body.queue,
    edit,
    image: image ?? undefined,
    project: typeof body.project === "string" ? body.project : undefined,
    instructions,
  });
  if (!started.ok) return NextResponse.json({ error: started.error }, { status: started.status });
  if (started.queued) return NextResponse.json({ queued: true, thread_id: started.threadId, position: started.position });
  return streamRun(req.signal, started.live);
}

/** The 3D model open in the Learning Station, so "this part" and "this step" mean something. */
function modelContext(m?: { id?: string; part?: string | null; step?: number | null }): string {
  if (!m || typeof m.id !== "string") return "";
  const got = getModel(m.id);
  if (!got) return "";
  const s = got.scene;
  const step = typeof m.step === "number" && s.steps[m.step] ? ` They're on walkthrough step ${m.step + 1}, "${s.steps[m.step].title}".` : "";
  return "\n\nThe 3D view is open beside the chat instead of a page, showing this model:\n<model>\n" +
    describeScene(s, typeof m.part === "string" ? m.part : null) + `\n</model>${step} "This part" means the selected part. ` +
    "To change or extend the model, write a new model3d block with the same id.";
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
