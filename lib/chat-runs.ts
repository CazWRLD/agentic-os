/**
 * Chat turns that live on the server, not in the browser tab.
 *
 * A turn starts a Hermes run and this module reads it to the end, whatever
 * the page does: minimize the window, switch chats, reload, or close it and
 * the run keeps going and the thread is saved as it goes. Pages subscribe to
 * a run to watch it (the whole event list is replayed first, so a page that
 * comes back mid-turn catches up), and only an explicit stop ends it early.
 *
 * Several turns can run at once, one per thread, which is how the assistant
 * works on a task in one chat while you talk to it in another.
 */

import { hermes, type ApprovalChoice } from "./hermes";
import {
  historyFor, newThreadId, readThread, relayReport, saveThread, titleFrom, type Report,
  type ChatPart, type ChatStep, type ChatThread, type ChatTurn,
} from "./chats";
import { isHousekeeping, isPlanStep, planFrom, stepDoing } from "./chat-steps";
import { modelErrorMessage, recordModelRun } from "./model-health";
import { listProjects, projectInstructions, readProject } from "./projects";

/** What a page receives, as NDJSON lines (see app/api/chat/route.ts). */
export type RunEvent =
  | { type: "thread"; id: string; title: string }
  | { type: "start"; run_id: string }
  | { type: "text"; text: string }
  | { type: "step"; index: number; tool: string; input?: string }
  | { type: "step_done"; index: number; output?: string }
  | { type: "done"; usage?: { input_tokens: number; output_tokens: number } }
  | { type: "stopped" }
  | { type: "error"; message: string }
  | { type: "approval"; request_id?: string; command?: string; description?: string; choices: string[]; expires: number }
  | { type: "approval_done"; request_id?: string; choice?: string };

/** Hermes denies an unanswered approval after this long (tools/approval: 300 s). */
const APPROVAL_WINDOW_MS = 300_000;

export type PendingApproval = Extract<RunEvent, { type: "approval" }>;

type Status = "running" | "done" | "stopped" | "error";

type Live = {
  threadId: string;
  title: string;
  /** The project the chat belongs to, if any. */
  project?: string;
  /** Started as a background task (from "Run in background" or moved there). */
  background: boolean;
  runId: string | null;
  status: Status;
  started: number;
  ended?: number;
  events: RunEvent[];
  listeners: Set<(ev: RunEvent) => void>;
  turn: Extract<ChatTurn, { role: "assistant" }>;
  steps: ChatStep[];
  stopRequested: boolean;
  /** A command waiting for the user's yes/no, if any. */
  approval?: PendingApproval;
  /** The chat was deleted: stop, and don't save it back. */
  discarded?: boolean;
};

/** A run as the Tasks list shows it. */
export type RunSummary = {
  thread_id: string;
  title: string;
  project?: string;
  project_name?: string;
  background: boolean;
  status: Status;
  started: number;
  ended?: number;
  /** "Step 2 of 4: Search for competitors", or what it's doing right now. */
  doing?: string;
  plan?: { done: number; total: number };
  /** The start of the reply, once there is one. */
  preview?: string;
  /** The reply ends by asking the user something: the project is waiting on them. */
  asks?: boolean;
  error?: string;
};

// One registry per server process (kept on globalThis so dev reloads don't lose runs).
const g = globalThis as unknown as { __aosRuns?: Map<string, Live> };
const runs: Map<string, Live> = (g.__aosRuns ??= new Map());

/** Project reports waiting for a chat that was mid-turn when they arrived. */
const waiting: Map<string, Report[]> = ((globalThis as unknown as { __aosWaiting?: Map<string, Report[]> }).__aosWaiting ??= new Map());

const KEEP_FINISHED_MS = 60 * 60_000;

function prune() {
  const now = Date.now();
  for (const [id, r] of runs) if (r.status !== "running" && r.ended && now - r.ended > KEEP_FINISHED_MS) runs.delete(id);
}

export function activeRun(threadId: string): Live | undefined {
  const r = runs.get(threadId);
  return r && r.status === "running" ? r : undefined;
}

export function getRun(threadId: string): Live | undefined {
  return runs.get(threadId);
}

/**
 * Start a turn. Returns once the thread is saved with the question; the run
 * itself carries on in the background.
 */
export function startTurn(opts: {
  text: string;
  threadId?: string;
  instructions: string;
  background?: boolean;
  /** For a new chat: the project it belongs to. An existing chat keeps its own. */
  project?: string;
  /** For a new project chat: the general chat it reports back to. */
  reportTo?: string;
}): { ok: true; live: Live } | { ok: false; status: number; error: string } {
  prune();
  let thread: ChatThread | null = opts.threadId ? readThread(opts.threadId) : null;
  if (opts.threadId && !thread) return { ok: false, status: 404, error: "thread not found" };
  if (thread && activeRun(thread.id)) return { ok: false, status: 409, error: "This chat is still working on your last message. Stop it, or start a new chat." };
  const now = Date.now();
  if (!thread) {
    if (opts.project && !readProject(opts.project)) return { ok: false, status: 404, error: "project not found" };
    thread = { id: newThreadId(), title: titleFrom(opts.text), created: now, updated: now, turns: [], ...(opts.project ? { project: opts.project } : {}), ...(opts.project && opts.reportTo ? { reportTo: opts.reportTo } : {}) };
  }
  // A project's chat carries that project's brief, folder and memory (read fresh each turn), and nothing from the others.
  const instructions = opts.instructions + (thread.project ? projectInstructions(thread.project) : projectsOverview());

  const history = historyFor(thread);
  thread.turns.push({ role: "user", content: opts.text, at: now });
  const parts: ChatPart[] = [];
  const turn: Extract<ChatTurn, { role: "assistant" }> = { role: "assistant", parts, at: now, status: "streaming" };
  thread.turns.push(turn);
  thread.updated = now;
  saveThread(thread);

  const live: Live = {
    threadId: thread.id, title: thread.title, project: thread.project, background: !!opts.background, runId: null, status: "running",
    started: now, events: [], listeners: new Set(), turn, steps: [], stopRequested: false,
  };
  runs.set(thread.id, live);
  void drive(live, thread, opts.text, history, instructions);
  return { ok: true, live };
}

/**
 * For a general chat (not inside a project): the user's projects and where each
 * stands, so the assistant can answer "how's the podcast going?" and point at them.
 * References written as [Name](project:<id>) show as live chips with a status card.
 */
function projectsOverview(): string {
  const ps = listProjects();
  if (!ps.length) return "";
  const live = summaries();
  const lines = ps.map((p) => {
    const rs = live.filter((r) => r.project === p.id);
    const now = rs.filter((r) => r.status === "running");
    const last = rs.find((r) => r.status !== "running");
    const state = now.length
      ? `working: ${now.map((r) => `[${r.title.replace(/[[\]]/g, "")}](chat:${r.thread_id}) (${r.plan ? `step ${Math.min(r.plan.done + 1, r.plan.total)} of ${r.plan.total}, ` : ""}${r.doing ?? "working"})`).join("; ")}`
      : last ? `last task ${last.status === "done" ? "finished" : last.status === "stopped" ? "stopped" : "didn't finish"}: [${last.title.replace(/[[\]]/g, "")}](chat:${last.thread_id})`
        : "idle";
    return `- [${p.name}](project:${p.id})${p.brief ? `: ${p.brief.replace(/\s+/g, " ").slice(0, 160)}` : ""} (${state})`;
  });
  return "\n\nTHE USER'S PROJECTS: they run separate projects with you, each in its own workspace on the Projects page. This chat is outside all of them. " +
    "When you mention a project or one of its tasks, write it exactly as the link below, for example [Name](project:<id>): it shows as a chip the user can hover for live status. " +
    "Don't do a project's work yourself in this chat. To hand work to a project, end your reply with one block per task, exactly like this:\n" +
    "```handoff\nproject: <project id>\ntask: <the full request, written so it stands on its own>\n```\n" +
    "The Console starts each task in that project's own chat right away (up to three per reply), and the project reports back here when it's done. " +
    "Say in a sentence what you handed off; don't promise results. Only hand off when the user asked for the work or agreed to it.\n" + lines.join("\n");
}

function emit(live: Live, ev: RunEvent) {
  live.events.push(ev);
  for (const fn of live.listeners) { try { fn(ev); } catch { /* a page went away */ } }
}

async function drive(live: Live, t: ChatThread, text: string, history: ReturnType<typeof historyFor>, instructions: string) {
  const { turn, steps } = live;
  const parts = turn.parts;
  const appendText = (s: string) => {
    const last = parts[parts.length - 1];
    if (last?.kind === "text") last.text += s;
    else parts.push({ kind: "text", text: s });
  };
  // Save as it goes, so a page that opens the chat mid-turn sees the work so far.
  let lastSave = Date.now();
  const saveSoon = () => {
    if (live.discarded || Date.now() - lastSave < 3000) return;
    lastSave = Date.now();
    t.updated = lastSave;
    try { saveThread(t); } catch { /* saved again at the end */ }
  };

  emit(live, { type: "thread", id: t.id, title: t.title });
  // With several projects starting at once, Hermes can refuse a run that has done
  // nothing yet (its concurrency cap, or a dependency install another run started).
  // Such a run gets one more try a few seconds later; a run that did any work never does.
  const untouched = (attempt: number) =>
    attempt === 0 && !parts.length && !live.stopRequested && !live.discarded && Date.now() - live.started < 120_000;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const run = await hermes().startRun({ input: text, conversationHistory: history, instructions });
        live.runId = run.run_id;
        emit(live, { type: "start", run_id: run.run_id });
        if (live.stopRequested) void hermes().stopRun(run.run_id).catch(() => {});

        for await (const ev of hermes().runEvents(run.run_id)) {
          if (ev.event === "message.delta") {
            appendText(ev.delta);
            emit(live, { type: "text", text: ev.delta });
          } else if (ev.event === "tool.started") {
            const step: ChatStep = { tool: ev.tool ?? ev.tool_name ?? "tool", input: ev.preview, status: "running", started: Date.now() };
            steps.push(step);
            parts.push({ kind: "step", step });
            emit(live, { type: "step", index: steps.length - 1, tool: step.tool, input: step.input });
          } else if (ev.event === "tool.completed") {
            // Hermes doesn't tag completions with an id: close the oldest open call of that tool.
            const name = ev.tool ?? ev.tool_name ?? "tool";
            const i = steps.findIndex((s) => s.status === "running" && s.tool === name);
            if (i >= 0) {
              steps[i].status = "done";
              steps[i].output = ev.preview;
              steps[i].ended = Date.now();
              emit(live, { type: "step_done", index: i, output: ev.preview });
            }
          } else if (ev.event === "approval.request") {
            const a: PendingApproval = {
              type: "approval", request_id: ev.request_id, command: ev.command, description: ev.description,
              choices: ev.choices?.length ? ev.choices : ["once", "deny"], expires: Date.now() + APPROVAL_WINDOW_MS,
            };
            live.approval = a;
            emit(live, a);
          } else if (ev.event === "approval.responded" || ev.event === "approval.settled") {
            live.approval = undefined;
            emit(live, { type: "approval_done", request_id: ev.request_id, choice: ev.choice });
          } else if (ev.event === "run.completed") {
            // Some runs send the whole answer only here.
            const said = parts.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text).join("");
            if (!said.trim() && ev.output) { appendText(ev.output); emit(live, { type: "text", text: ev.output }); }
            if (!said.trim() && !ev.output && steps.length === 0) {
              // A provider that fails quietly ends the run "completed" with nothing in it.
              turn.status = "error";
              turn.error = modelErrorMessage("");
              recordModelRun(false, "empty reply");
              continue;
            }
            turn.status = "done";
            turn.usage = ev.usage ? { input_tokens: ev.usage.input_tokens, output_tokens: ev.usage.output_tokens } : undefined;
            recordModelRun(true);
          } else if (ev.event === "run.failed") {
            if (live.stopRequested) { turn.status = "stopped"; continue; }
            // Unfinished turns (iteration budget, partial) fail without an `error`: keep their text.
            const extra = ev as { output?: string; turn_exit_reason?: string };
            const said = parts.some((p) => p.kind === "text" && p.text.trim());
            if (!said && extra.output) { appendText(extra.output); emit(live, { type: "text", text: extra.output }); }
            const raw = ev.error || extra.turn_exit_reason || "";
            turn.status = "error";
            turn.error = ev.error ? modelErrorMessage(raw) : `The run stopped before finishing${raw ? ` (${raw})` : ""}.`;
            if (ev.error) recordModelRun(false, raw);
          }
          saveSoon();
        }
        if (turn.status === "error" && untouched(attempt)) {
          turn.status = "streaming";
          turn.error = undefined;
          await new Promise((r) => setTimeout(r, 8000));
          continue;
        }
        if (turn.status === "streaming") turn.status = live.stopRequested ? "stopped" : "done";
        // A general chat can hand tasks to projects (```handoff blocks): start each one there.
        if (turn.status === "done" && !live.project) handOff(turn, t.id);
      } catch (e) {
        if (untouched(attempt)) { await new Promise((r) => setTimeout(r, 8000)); continue; }
        turn.status = live.stopRequested ? "stopped" : "error";
        if (turn.status === "error") {
          turn.error = modelErrorMessage((e as Error).message);
          recordModelRun(false, (e as Error).message);
        }
      }
      break;
    }
  } finally {
    for (const s of steps) if (s.status === "running") { s.status = "done"; s.ended = Date.now(); }
    if (live.approval) { live.approval = undefined; emit(live, { type: "approval_done" }); }
    t.updated = Date.now();
    if (!live.discarded) try { saveThread(t); } catch { /* the reply still reached the page */ }
    live.status = turn.status === "streaming" ? "done" : (turn.status as Status);
    live.ended = Date.now();
    emit(live, turn.status === "done"
      ? { type: "done", usage: turn.usage }
      : turn.status === "stopped" ? { type: "stopped" } : { type: "error", message: turn.error ?? "Something went wrong." });
    live.listeners.clear();
    // A project's task reports back to the lead chat, labelled with where it came from.
    if (live.project && !live.discarded && turn.status !== "stopped") {
      try {
        const text = reportOf(turn);
        const report: Report = { project: live.project, thread: t.id, title: t.title, text, ok: turn.status === "done", asks: turn.status === "done" && asksUser(text) };
        const r = relayReport(report, t.reportTo, (id) => !!activeRun(id));
        if (r && !r.done) waiting.set(r.to, [...(waiting.get(r.to) ?? []), report]);
      } catch { /* the project chat still has the reply */ }
    }
    // Reports that arrived while this chat was mid-turn go in now that its turn is saved.
    const queued = waiting.get(t.id);
    if (queued) {
      waiting.delete(t.id);
      for (const q of queued) try { relayReport(q, t.id, () => false); } catch { /* dropped */ }
    }
  }
}

/** A reply that ends with a question for the user. */
export function asksUser(text: string): boolean {
  const last = text.trim().split(/\n\s*\n/).pop() ?? "";
  return /\?\s*[)*_"'”]*\s*$/.test(last);
}

const HANDOFF = /```handoff[^\n]*\n([\s\S]*?)```/g;

/**
 * Start the tasks a general-chat reply handed to projects (up to three). Each
 * block gets a `chat:` line with the new chat's id, so its card links to the work.
 */
export function handOff(turn: Extract<ChatTurn, { role: "assistant" }>, from: string) {
  let started = 0;
  for (const part of turn.parts) {
    if (part.kind !== "text" || !part.text.includes("```handoff")) continue;
    part.text = part.text.replace(HANDOFF, (block, body: string) => {
      const field = (k: string) => new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, "mi").exec(body)?.[1]?.trim();
      const project = field("project")?.replace(/^project:/, "");
      const task = body.replace(/^\s*(project|chat)\s*:.*$/gim, "").replace(/^\s*task\s*:\s*/im, "").trim();
      if (!project || !task || field("chat") || started >= 3 || !readProject(project)) return block;
      const res = startTurn({
        text: task, project, background: true, reportTo: from,
        instructions: "You are working on a task handed to you from the user's lead chat in the Agentic OS Console. The user isn't watching this chat, " +
          "so finish the task fully on your own, then end with a short summary of what you did and anything you need from them. " +
          "Use your todo_list tool to plan anything with more than a couple of steps. Markdown renders. " +
          `(Handed off from chat ${from}.)`,
      });
      if (!res.ok) return block;
      started++;
      return "```handoff\nproject: " + project + "\nchat: " + res.live.threadId + "\ntask: " + task + "\n```";
    });
  }
}

/** The gist of a finished reply for the lead chat: its last paragraphs, about 700 characters. */
function reportOf(turn: Extract<ChatTurn, { role: "assistant" }>): string {
  const text = turn.parts.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text).join("").trim();
  if (!text) return "";
  if (text.length <= 900) return text;
  const paras = text.split(/\n\s*\n/);
  let out = "";
  for (let i = paras.length - 1; i >= 0 && out.length < 700; i--) out = paras[i] + (out ? `\n\n${out}` : "");
  return out.length > 1200 ? `…${out.slice(-1200)}` : `…\n\n${out}`;
}

/** Watch a run: replays everything so far from `from`, then live events. Returns unsubscribe. */
export function subscribe(live: Live, fn: (ev: RunEvent) => void, from = 0): () => void {
  for (const ev of live.events.slice(from)) fn(ev);
  if (live.status !== "running") return () => {};
  live.listeners.add(fn);
  return () => { live.listeners.delete(fn); };
}

/**
 * A run as an NDJSON response. The page going away (another chat, reload,
 * closed window) only stops the watching: the run keeps going on the server.
 */
export function streamRun(signal: AbortSignal, live: Live, from = 0): Response {
  let unsub = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      let open = true;
      const close = () => { if (!open) return; open = false; unsub(); try { controller.close(); } catch { /* closed */ } };
      signal.addEventListener("abort", close);
      unsub = subscribe(live, (ev) => {
        if (!open) return;
        try { controller.enqueue(enc.encode(JSON.stringify(ev) + "\n")); } catch { open = false; return; }
        if (ev.type === "done" || ev.type === "stopped" || ev.type === "error") close();
      }, from);
      if (live.status !== "running") close();
    },
    cancel() { unsub(); },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson", "cache-control": "no-cache", "x-content-type-options": "nosniff" },
  });
}

export async function discardTurn(threadId: string): Promise<void> {
  const live = runs.get(threadId);
  if (!live) return;
  live.discarded = true;
  await stopTurn(threadId);
  runs.delete(threadId);
}

export async function stopTurn(threadId: string): Promise<boolean> {
  const live = activeRun(threadId);
  if (!live) return false;
  live.stopRequested = true;
  if (live.runId) await hermes().stopRun(live.runId).catch(() => {});
  return true;
}

/**
 * Answer the pending approval of a chat's run. A tool call that hits an
 * approval blocks until this is called (or Hermes times out and denies it).
 */
export async function answerApproval(threadId: string, choice: ApprovalChoice, requestId?: string): Promise<{ ok: boolean; error?: string }> {
  const live = activeRun(threadId);
  if (!live?.runId) return { ok: false, error: "This chat has no running turn." };
  if (!live.approval) return { ok: false, error: "Nothing is waiting for approval." };
  const rid = requestId ?? live.approval.request_id;
  try {
    await hermes().approveRun(live.runId, choice, rid);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  // Hermes also emits approval.responded on the stream; clear now so the card goes away at once.
  if (live.approval && (!rid || live.approval.request_id === rid)) {
    live.approval = undefined;
    emit(live, { type: "approval_done", request_id: rid, choice });
  }
  return { ok: true };
}

/** Move a running turn to the background (the page stopped watching it on purpose). */
export function setBackground(threadId: string, on: boolean) {
  const live = runs.get(threadId);
  if (live) live.background = on;
}

export function summaries(): RunSummary[] {
  prune();
  return [...runs.values()].sort((a, b) => b.started - a.started).map((r) => {
    const all = r.steps;
    const plan = planFrom(all);
    const total = plan?.filter((p) => p.status !== "cancelled").length ?? 0;
    const done = plan?.filter((p) => p.status === "completed").length ?? 0;
    const current = plan?.find((p) => p.status === "in_progress");
    const step = [...all].reverse().find((s) => s.status === "running" && !isPlanStep(s) && !isHousekeeping(s));
    const text = r.turn.parts.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text).join("").trim();
    return {
      thread_id: r.threadId,
      title: r.title,
      project: r.project,
      project_name: r.project ? readProject(r.project)?.name : undefined,
      background: r.background,
      status: r.status,
      started: r.started,
      ended: r.ended,
      doing: r.status !== "running" ? undefined : r.approval ? "Waiting for your approval" : current ? current.content : step ? stepDoing(step) : text ? "Writing the reply" : "Thinking",
      plan: total ? { done, total } : undefined,
      preview: text ? text.replace(/[#*_`>|]/g, "").replace(/\s+/g, " ").slice(0, 220) : undefined,
      asks: r.status === "done" && asksUser(text) ? true : undefined,
      error: r.turn.error,
    };
  });
}
