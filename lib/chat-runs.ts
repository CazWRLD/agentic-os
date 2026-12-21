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

import { hermes, RunGoneError, type ApprovalChoice, type RunEvent as HermesRunEvent, type RunInfo } from "./hermes";
import {
  asksUser, gist, historyFor, leadThreadId, listThreads, mainThreadId, newThreadId, readThread, relayReport, replyText, saveThread, titleFrom, type Report,
  type ChatPart, type ChatStep, type ChatThread, type ChatTurn,
} from "./chats";
import { hasWholePlan, isHousekeeping, isPlanStep, planFrom, stepDoing } from "./chat-steps";
import { readPlanResult } from "./step-results";
import { editMessage } from "./chat-versions";
import { modelErrorMessage, recordModelRun } from "./model-health";
import { listProjects, projectInstructions, readProject } from "./projects";
import { getConfig } from "./config";
import { forgetPanelShot } from "./panel-shot";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readMedia, mediaPath } from "./media";

/** What a page receives, as NDJSON lines (see app/api/chat/route.ts). */
export type RunEvent =
  | { type: "thread"; id: string; title: string }
  | { type: "start"; run_id: string }
  | { type: "text"; text: string }
  | { type: "step"; index: number; tool: string; input?: string; call_id?: string }
  /** Sent again when a plan's result turns up after the call ended. */
  | { type: "step_done"; index: number; output?: string; error?: boolean }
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
  /** The chat this one reports back to when a turn ends. */
  reportTo?: string;
  /** Nobody is watching this turn: a thread started from Main, a forward, or a handoff. */
  background: boolean;
  model?: string;
  provider?: string;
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
  /** The chat it reports back to (Main, or the chat that handed it off). */
  report_to?: string;
  /** A command is waiting for the user's yes. */
  approval?: boolean;
  /** Follow-up messages waiting for this turn to finish. */
  queued?: number;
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

/** Messages sent to a chat while it was mid-turn: each starts its own turn once the current one ends. */
type Queued = { text: string; instructions: string; background: boolean; model?: string; provider?: string; image?: string; images?: string[] };
const queue: Map<string, Queued[]> = ((globalThis as unknown as { __aosQueue?: Map<string, Queued[]> }).__aosQueue ??= new Map());

/** Project reports waiting for a chat that was mid-turn when they arrived. */
const waiting: Map<string, Report[]> = ((globalThis as unknown as { __aosWaiting?: Map<string, Report[]> }).__aosWaiting ??= new Map());

const KEEP_FINISHED_MS = 60 * 60_000;
/**
 * Offline outbox: messages sent while Hermes is down wait on disk and go out when it's back.
 * An item leaves the file only once its reply finished (or you stopped it, or deleted/edited the
 * message). A failed send stays and retries with backoff; a crash mid-send retries on restart.
 * Delivery is at-least-once: a crash after Hermes answered but before the reply was saved resends.
 */
const OUTBOX_DIR = process.env.AGENTIC_OS_OUTBOX_DIR ?? join(process.env.LOCALAPPDATA || homedir(), "hermes", "agentic-os");
const OUTBOX = join(OUTBOX_DIR, "chat-outbox.jsonl");
export const OUTBOX_NOTE = "Queued — will send when Hermes reconnects.";

type OutboxItem = { id: string; text: string; threadId: string; instructions: string; background: boolean; at: number; model?: string; provider?: string; tries?: number; next?: number };
function readOutbox(): OutboxItem[] {
  let raw: string;
  try { raw = readFileSync(OUTBOX, "utf8"); } catch { return []; }
  const items: OutboxItem[] = [];
  const bad: string[] = [];
  for (const l of raw.split(/\r?\n/)) {
    if (!l.trim()) continue;
    try {
      const x = JSON.parse(l) as OutboxItem;
      if (x && typeof x.id === "string" && typeof x.text === "string" && typeof x.threadId === "string" && typeof x.at === "number") items.push(x);
      else bad.push(l);
    } catch { bad.push(l); }
  }
  // A damaged line is set aside (chat-outbox.jsonl.bad), never silently dropped.
  if (bad.length) { try { appendFileSync(`${OUTBOX}.bad`, bad.join("\n") + "\n", "utf8"); writeOutbox(items); } catch { /* retried next read */ } }
  return items;
}
function writeOutbox(items: OutboxItem[]) {
  mkdirSync(OUTBOX_DIR, { recursive: true });
  const tmp = `${OUTBOX}.tmp`;
  writeFileSync(tmp, items.map((x) => JSON.stringify(x)).join("\n") + (items.length ? "\n" : ""), "utf8");
  renameSync(tmp, OUTBOX);
}
function enqueueOutbox(item: OutboxItem) { const q = readOutbox(); q.push(item); writeOutbox(q); }
function removeOutbox(id: string) { writeOutbox(readOutbox().filter((x) => x.id !== id)); }
function deferOutbox(id: string) {
  writeOutbox(readOutbox().map((x) => {
    if (x.id !== id) return x;
    const tries = (x.tries ?? 0) + 1;
    return { ...x, tries, next: Date.now() + Math.min(10_000 * 2 ** tries, 10 * 60_000) };
  }));
}
export function pendingOutbox() { return readOutbox().map(({ id, text, threadId, at }) => ({ id, text, thread_id: threadId, at })); }
const isOutboxNote = (x: ChatTurn | undefined) =>
  x?.role === "assistant" && x.parts.length === 1 && x.parts[0].kind === "text" && x.parts[0].text === OUTBOX_NOTE;

const og = globalThis as unknown as { __aosOutboxFlushing?: boolean; __aosOutboxTimer?: ReturnType<typeof setInterval> };
/** Send what's waiting, oldest first; one chat's messages keep their order. */
export async function flushOutbox(): Promise<void> {
  if (og.__aosOutboxFlushing || !existsSync(OUTBOX)) return;
  og.__aosOutboxFlushing = true;
  try {
    if (!readOutbox().length) return;
    if (!(await hermes().status().then((s) => s.running).catch(() => false))) return;
    const held = new Set<string>(); // a chat whose earlier message is still waiting
    for (const item of readOutbox()) {
      if (held.has(item.threadId)) continue;
      if ((item.next ?? 0) > Date.now() || activeRun(item.threadId)) { held.add(item.threadId); continue; }
      const t = readThread(item.threadId);
      if (!t) { removeOutbox(item.id); continue; } // the chat was deleted
      const userIndex = t.turns.findIndex((x) => x.role === "user" && x.content === item.text && x.at === item.at);
      if (userIndex < 0) { removeOutbox(item.id); continue; } // the message was edited or removed
      const after = t.turns[userIndex + 1];
      if (after?.role === "assistant" && after.status === "done" && !isOutboxNote(after)) { removeOutbox(item.id); continue; } // answered before a restart
      if (after?.role === "assistant") t.turns.splice(userIndex + 1, 1); // the note, or an earlier attempt that failed or was cut off
      const history = historyFor({ ...t, turns: t.turns.slice(0, userIndex) });
      const now = Date.now();
      const turn: Extract<ChatTurn, { role: "assistant" }> = { role: "assistant", parts: [], at: now, status: "streaming" };
      t.turns.splice(userIndex + 1, 0, turn);
      t.updated = now;
      saveThread(t);
      const live: Live = { threadId: t.id, title: t.title, project: t.project, background: item.background, reportTo: t.reportTo,
        model: item.model, provider: item.provider, runId: null, status: "running", started: now, events: [], listeners: new Set(), turn, steps: [], stopRequested: false };
      runs.set(t.id, live);
      try { await drive(live, t, item.text, history, item.instructions); } catch { /* status below decides */ }
      if (turn.status === "done" || turn.status === "stopped") removeOutbox(item.id);
      else { deferOutbox(item.id); held.add(item.threadId); }
    }
  } finally { og.__aosOutboxFlushing = false; }
}
// Not during `next build`: that process must never send anything.
if (process.env.NEXT_PHASE !== "phase-production-build" && !og.__aosOutboxTimer) {
  og.__aosOutboxTimer = setInterval(() => { void flushOutbox(); }, 10_000);
  og.__aosOutboxTimer.unref?.();
}

/**
 * After the Console restarts (a new build, its watchdog, a crash), turns that were mid-run are
 * read on from Hermes, which kept working, so the reply lands in its chat instead of stopping at
 * "cut off". A run Hermes lost too (it restarted as well) ends with a note to say "continue".
 */
function adoptOrphans() {
  for (const s of listThreads(1000)) {
    if (runs.has(s.id)) continue;
    const t = readThread(s.id);
    if (!t) continue;
    const at = t.turns.length - 1;
    const turn = t.turns[at];
    if (!turn || turn.role !== "assistant" || turn.status !== "streaming" || !turn.runId) continue;
    const ask = t.turns.slice(0, at).reverse().find((x) => x.role === "user");
    const steps = turn.parts.flatMap((p) => (p.kind === "step" ? [p.step] : []));
    // A page that opens the chat rebuilds the reply from the events: start them with what's already saved.
    const events: RunEvent[] = [{ type: "thread", id: t.id, title: t.title }, { type: "start", run_id: turn.runId }];
    let n = 0;
    for (const p of turn.parts) {
      if (p.kind === "text") events.push({ type: "text", text: p.text });
      else {
        events.push({ type: "step", index: n, tool: p.step.tool, input: p.step.input, call_id: p.step.callId });
        if (p.step.status === "done") events.push({ type: "step_done", index: n, output: p.step.output, error: p.step.error });
        n++;
      }
    }
    const live: Live = {
      threadId: t.id, title: t.title, project: t.project, background: !!turn.background, reportTo: t.reportTo, runId: turn.runId,
      status: "running", started: turn.at, events, listeners: new Set(), turn, steps, stopRequested: false,
    };
    runs.set(t.id, live);
    void drive(live, t, ask?.role === "user" ? ask.content : "", [], "", undefined, turn.runId).catch(() => { /* drive saves its own end */ });
  }
}
const adoptFlag = globalThis as unknown as { __aosAdopted?: boolean };
if (process.env.NEXT_PHASE !== "phase-production-build" && !adoptFlag.__aosAdopted) {
  adoptFlag.__aosAdopted = true;
  setTimeout(() => { try { adoptOrphans(); } catch { /* the chats stay as saved */ } }, 2000).unref?.();
}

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
  /** For a new chat: the chat it reports back to when a turn ends (Main, or the chat that handed it off). */
  reportTo?: string;
  /** For a new chat: its name (else the start of the request). */
  title?: string;
  /** For a new chat: how it started. */
  origin?: ChatThread["origin"];
  /** The chat is mid-turn: queue this to run as soon as that turn ends, instead of refusing it. */
  queue?: boolean;
  /**
   * Edit a message you sent: `text` replaces the message at `index` (whose text
   * must still be `was`), the turns after it are kept as its earlier version, and
   * the reply starts fresh from the history before it (lib/chat-versions.ts).
   */
  edit?: { index: number; was: string };
  /** The browser panel's screenshot for this message (a data URL); kept in memory only, then forgotten (lib/panel-shot.ts). */
  image?: string;
  images?: string[];
  /** Global/per-thread Hermes route, captured for this turn so changes never alter an in-flight run. */
  model?: string;
  provider?: string;
  outbox?: boolean;
}): { ok: true; live: Live; queued?: false } | { ok: true; queued: true; threadId: string; position: number } | { ok: false; status: number; error: string } {
  prune();
  if (opts.outbox) {
    let thread = opts.threadId ? readThread(opts.threadId) : null;
    if (opts.threadId && !thread) return { ok: false, status: 404, error: "thread not found" };
    if (!thread) { const now = Date.now(); thread = { id: newThreadId(), title: titleFrom(opts.text).replace(/^\p{Ll}/u, (c) => c.toUpperCase()), created: now, updated: now, turns: [] }; }
    const now = Date.now();
    thread.turns.push({ role: "user", content: opts.text, at: now });
    thread.turns.push({ role: "assistant", parts: [{ kind: "text", text: OUTBOX_NOTE }], at: now, status: "done" });
    thread.updated = now;
    saveThread(thread);
    enqueueOutbox({ id: `${now}-${Math.random().toString(36).slice(2)}`, text: opts.text, threadId: thread.id, instructions: opts.instructions, background: !!opts.background, at: now, model: opts.model, provider: opts.provider });
    return { ok: true, queued: true, threadId: thread.id, position: readOutbox().length };
  }
  let thread: ChatThread | null = opts.threadId ? readThread(opts.threadId) : null;
  if (opts.threadId && !thread) return { ok: false, status: 404, error: "thread not found" };
  if (opts.edit && !thread) return { ok: false, status: 400, error: "Only a message in a saved chat can be edited." };
  if (opts.edit && thread && activeRun(thread.id)) return { ok: false, status: 409, error: "Wait for this reply to finish (or stop it) before editing a message." };
  if (thread && activeRun(thread.id)) {
    if (!opts.queue) return { ok: false, status: 409, error: "This chat is still working on your last message. Stop it, or start a new chat." };
    const q = [...(queue.get(thread.id) ?? []), { text: opts.text, instructions: opts.instructions, background: !!opts.background, model: opts.model, provider: opts.provider, ...(opts.image ? { image: opts.image } : {}), ...(opts.images?.length ? { images: opts.images } : {}) }];
    queue.set(thread.id, q);
    return { ok: true, queued: true, threadId: thread.id, position: q.length };
  }
  const now = Date.now();
  if (!thread) {
    if (opts.project && !readProject(opts.project)) return { ok: false, status: 404, error: "project not found" };
    const title = opts.title?.replace(/\s+/g, " ").trim().slice(0, 70);
    thread = {
      id: newThreadId(), title: title || titleFrom(opts.text).replace(/^\p{Ll}/u, (c) => c.toUpperCase()), created: now, updated: now, turns: [],
      ...(opts.project ? { project: opts.project } : {}), ...(opts.reportTo ? { reportTo: opts.reportTo } : {}), ...(opts.origin ? { origin: opts.origin } : {}),
    };
  }
  if (thread.resolved) thread.resolved = false; // a new message brings a put-away thread back
  // A project's chat carries that project's brief, folder and memory (read fresh each turn), and nothing from the others.
  // Main is the coordinator: it sees every thread and project. A thread sees the projects, and knows it's a thread.
  const isMain = thread.id === leadThreadId();
  const instructions = opts.instructions + (thread.project ? projectInstructions(thread.project) : isMain ? coordinatorBrief() : threadBrief(thread));

  let history: ReturnType<typeof historyFor>;
  if (opts.edit) {
    // Hermes runs take the history with each request (no server-side session to rewind),
    // so an edit just sends the turns before the message: the reply starts fresh from there.
    const { index, was } = opts.edit;
    const u = thread.turns[index];
    if (!u || u.role !== "user" || u.content !== was) return { ok: false, status: 409, error: "That message changed since this page loaded. Reopen the chat and try again." };
    const edited = editMessage(thread.turns, index, opts.text, now);
    if (!edited) return { ok: false, status: 400, error: "Only your own messages can be edited." };
    history = historyFor({ ...thread, turns: thread.turns.slice(0, index) });
    thread.turns = edited;
  } else {
    history = historyFor(thread);
    thread.turns.push({ role: "user", content: opts.text, at: now });
  }
  const parts: ChatPart[] = [];
  const turn: Extract<ChatTurn, { role: "assistant" }> = { role: "assistant", parts, at: now, status: "streaming" };
  thread.turns.push(turn);
  thread.updated = now;
  saveThread(thread);

  const live: Live = {
    threadId: thread.id, title: thread.title, project: thread.project, background: !!opts.background, reportTo: thread.reportTo, model: opts.model, provider: opts.provider, runId: null, status: "running",
    started: now, events: [], listeners: new Set(), turn, steps: [], stopRequested: false,
  };
  runs.set(thread.id, live);
  void drive(live, thread, opts.text, history, instructions, opts.image, undefined, opts.images);
  return { ok: true, live };
}

/**
 * For a general chat (not inside a project): the user's projects and where each
 * stands, so the assistant can answer "how's the podcast going?" and point at them.
 * References written as [Name](project:<id>) show as live chips with a status card.
 */
function projectsOverview(handoff = true): string {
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
    (handoff ? "" : "Projects are handed work from Main, not from here.\n" + lines.join("\n")) + (!handoff ? "" : "Don't do a project's work yourself in this chat. To hand work to a project, end your reply with one block per task, exactly like this:\n" +
    "```handoff\nproject: <project id>\ntask: <the full request, written so it stands on its own>\n```\n" +
    "The Console starts each task in that project's own chat right away (up to three per reply), and the project reports back here when it's done. " +
    "Say in a sentence what you handed off; don't promise results. Only hand off when the user asked for the work or agreed to it.\n" + lines.join("\n"));
}

const STATE_WORD: Record<string, string> = { working: "working", needs_you: "NEEDS THE USER", done: "done", failed: "failed", stopped: "stopped", new: "not started" };

/**
 * Main's standing brief: it is the coordinator. Quick asks it answers itself;
 * real work becomes a named thread that runs on its own and reports back here.
 */
function coordinatorBrief(): string {
  const live = summaries();
  const threads = listThreads(40, null).filter((t) => t.id !== leadThreadId() && !t.resolved).slice(0, 25);
  const rows = threads.map((t) => {
    const r = live.find((x) => x.thread_id === t.id && x.status === "running");
    const st = r ? (r.approval ? "NEEDS THE USER (approval)" : `working${r.plan ? `, step ${Math.min(r.plan.done + 1, r.plan.total)} of ${r.plan.total}` : ""}: ${r.doing ?? ""}`) : STATE_WORD[t.state];
    return `- [${t.title.replace(/[[\]]/g, "")}](chat:${t.id}) (${st})${!r && t.preview ? `: ${t.preview.slice(0, 120)}` : ""}`;
  });
  return "\n\nYOU ARE IN MAIN, the user's home base with you. Here you are their coordinator, like a chief of staff who runs a team of threads. " +
    "Answer quick asks yourself, right here: a fact, an opinion, a short draft, a status check, a single quick action. " +
    "Anything that is real work (research, building, writing something long, several steps, browsing many pages, anything over a minute or two) becomes its own THREAD. " +
    "A thread is a separate chat where you work on that one piece on your own while the user keeps talking to you here; it reports back to Main when it finishes or needs them. " +
    "To start threads, end your reply with one block per thread, exactly like this:\n" +
    "```thread\ntitle: <3 to 6 words, sentence case, leads with a verb, e.g. Research podcast hosting options>\ntask: <the full request, written so it stands on its own, with everything the thread needs from this conversation>\n```\n" +
    "Up to four per reply. Before the blocks, say in ONE short line what you started (the blocks show as live cards with the thread's name, so don't repeat the task). " +
    "Split separate pieces of work into separate threads so they run in parallel. Never do a thread's work in Main, and don't promise results. " +
    "To send more instructions to a thread that already exists, use the same block with `to: <thread id>` instead of `title:`. " +
    "When a report from a thread lands here (it starts with [Report from thread …]) and the user asks about it, answer from it. " +
    "When the user asks how things are going, lead with what needs them, then what's working, then what's done, linking each thread as [Title](chat:<id>). " +
    "When you need the user to choose, end with a decision block: ```decision\nquestion: <the question>\n- <option> (recommended)\n- <option>\n``` (2 to 4 options, mark one recommended).\n" +
    (rows.length ? `THE USER'S OPEN THREADS:\n${rows.join("\n")}\n` : "The user has no open threads yet.\n") +
    projectsOverview();
}

/** A thread's standing brief: one piece of work, reported back to Main. */
function threadBrief(t: ChatThread): string {
  return `\n\nYOU ARE IN A THREAD titled “${t.title}”: one piece of work, separate from the user's Main chat. ` +
    (t.reportTo ? "When each turn ends, its last paragraphs go back to Main as a report, so end with a short summary: what you did, where the results are (full file paths or links), and anything you need from the user. " : "") +
    "Stay on this thread's task. If you need the user to choose, end with a decision block: ```decision\nquestion: <the question>\n- <option> (recommended)\n- <option>\n```." +
    projectsOverview(false);
}

function emit(live: Live, ev: RunEvent) {
  live.events.push(ev);
  for (const fn of live.listeners) { try { fn(ev); } catch { /* a page went away */ } }
}

/** The stream to Hermes was cut (it restarted, went down, or the socket dropped): not the model's fault. */
const CONNECTION_ERROR = /^terminated$|ECONNRESET|ECONNREFUSED|socket|other side closed|fetch failed|Failed to connect to run events/i;
/** How long a turn waits for Hermes to come back. A restart takes ~3 min, longer when it updates first. */
const HERMES_WAIT_MS = 10 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** What Hermes is told when it restarted mid-turn and the turn picks itself up. */
const RESUME_PROMPT =
  "Hermes restarted while you were working on my last message, so that run was cut off. Your reply so far is above. " +
  "Pick up where you left off: check what already got done before redoing anything, and don't repeat what you already said.";

/** Waits until Hermes answers its health check. false: it didn't within `ms`, or the turn was stopped or deleted. */
async function waitForHermes(live: Live, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    if (live.discarded) return false;
    if (await hermes().status().then((s) => s.running).catch(() => false)) return true;
    if (live.stopRequested || Date.now() >= until) return false;
    await sleep(3000);
  }
}

/**
 * Runs one turn to its end. A dropped stream is picked up again where it broke (Hermes replays
 * what was missed, or the run's status has the finished reply), a Hermes restart is waited out,
 * and a run Hermes lost in a restart is started again once, from what was said so far.
 * `adopt`: a run already going in Hermes (the Console restarted mid-turn): read it instead of starting one.
 */
async function drive(live: Live, t: ChatThread, text: string, history: ReturnType<typeof historyFor>, instructions: string, image?: string, adopt?: string, images?: string[]) {
  const { turn, steps } = live;
  const parts = turn.parts;
  const appendText = (s: string) => {
    const last = parts[parts.length - 1];
    if (last?.kind === "text") last.text += s;
    else parts.push({ kind: "text", text: s });
  };
  const said = () => parts.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text).join("");
  // Save as it goes, so a page that opens the chat mid-turn sees the work so far.
  let lastSave = Date.now();
  const saveSoon = (now = false) => {
    if (live.discarded || (!now && Date.now() - lastSave < 3000)) return;
    lastSave = Date.now();
    t.updated = lastSave;
    try { saveThread(t); } catch { /* saved again at the end */ }
  };

  if (!adopt) emit(live, { type: "thread", id: t.id, title: t.title });
  let ended = false; // the run's own end arrived (from its stream or its status)

  /** Hermes ends a todo_list call without its result: read the plan from its log, which can lag a moment. */
  const recoverPlan = async (i: number) => {
    const step = steps[i];
    const nth = steps.slice(0, i).filter((s) => s.tool === step.tool).length;
    for (const wait of [0, 250, 750, 2000, 4000]) {
      if (wait) await sleep(wait);
      if (!turn.runId || live.discarded) return;
      let output: string | null = null;
      try { output = readPlanResult(turn.runId, { tool: step.tool, callId: step.callId, nth }); } catch { /* busy: try again */ }
      if (!output) continue;
      step.output = output;
      if (live.status === "running") { emit(live, { type: "step_done", index: i, output, error: step.error }); saveSoon(true); }
      return;
    }
  };

  const handle = (ev: HermesRunEvent) => {
    if (ev.event === "message.delta") {
      appendText(ev.delta);
      emit(live, { type: "text", text: ev.delta });
    } else if (ev.event === "tool.started") {
      const step: ChatStep = { tool: ev.tool ?? ev.tool_name ?? "tool", input: ev.preview, callId: ev.tool_call_id, status: "running", started: Date.now() };
      steps.push(step);
      parts.push({ kind: "step", step });
      emit(live, { type: "step", index: steps.length - 1, tool: step.tool, input: step.input, call_id: step.callId });
    } else if (ev.event === "tool.completed") {
      // Older Hermes doesn't tag completions with an id: close the oldest open call of that tool.
      const name = ev.tool ?? ev.tool_name ?? "tool";
      const byId = ev.tool_call_id ? steps.findIndex((s) => s.status === "running" && s.callId === ev.tool_call_id) : -1;
      const i = byId >= 0 ? byId : steps.findIndex((s) => s.status === "running" && s.tool === name);
      if (i >= 0) {
        steps[i].status = "done";
        steps[i].output = ev.preview;
        steps[i].ended = Date.now();
        if (ev.error === true) steps[i].error = true;
        emit(live, { type: "step_done", index: i, output: ev.preview, error: steps[i].error });
        if (isPlanStep(steps[i]) && !hasWholePlan(ev.preview)) void recoverPlan(i);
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
      ended = true;
      // Some runs send the whole answer only here.
      const before = said();
      if (!before.trim() && ev.output) { appendText(ev.output); emit(live, { type: "text", text: ev.output }); }
      if (!before.trim() && !ev.output && steps.length === 0) {
        // A provider that fails quietly ends the run "completed" with nothing in it.
        turn.status = "error";
        turn.error = modelErrorMessage("");
        recordModelRun(false, "empty reply");
        return;
      }
      turn.status = "done";
      turn.usage = ev.usage ? { input_tokens: ev.usage.input_tokens, output_tokens: ev.usage.output_tokens } : undefined;
      recordModelRun(true);
    } else if (ev.event === "run.failed") {
      ended = true;
      if (live.stopRequested) { turn.status = "stopped"; return; }
      // Unfinished turns (iteration budget, partial) fail without an `error`: keep their text.
      const extra = ev as { output?: string; turn_exit_reason?: string };
      if (!said().trim() && extra.output) { appendText(extra.output); emit(live, { type: "text", text: extra.output }); }
      const raw = ev.error || extra.turn_exit_reason || "";
      turn.status = "error";
      turn.error = ev.error ? modelErrorMessage(raw) : `The run stopped before finishing${raw ? ` (${raw})` : ""}.`;
      if (ev.error) recordModelRun(false, raw);
    }
  };

  /** The stream missed the run's end: take it from the run's status, which keeps the whole reply. */
  const finishFrom = (info: RunInfo) => {
    ended = true;
    const before = said();
    const out = info.output ?? "";
    // Add only what the stream didn't deliver.
    const rest = out && out !== before ? (out.startsWith(before) ? out.slice(before.length) : before.trim() ? "" : out) : "";
    if (rest) { appendText(rest); emit(live, { type: "text", text: rest }); }
    if (info.status === "completed") {
      if (!said().trim() && steps.length === 0) { turn.status = "error"; turn.error = modelErrorMessage(""); return; }
      turn.status = "done";
      const u = info.usage;
      if (u && typeof u.input_tokens === "number") turn.usage = { input_tokens: u.input_tokens, output_tokens: u.output_tokens ?? 0 };
    } else if (live.stopRequested) {
      turn.status = "stopped";
    } else {
      const raw = info.error || info.turn_exit_reason || "";
      turn.status = "error";
      turn.error = info.error ? modelErrorMessage(raw) : `The run stopped before finishing${raw ? ` (${raw})` : ""}.`;
    }
  };

  /** Reads a run to its end, riding out dropped streams. "gone": Hermes no longer knows the run (it restarted). */
  const follow = async (runId: string): Promise<"ended" | "gone"> => {
    let watchStatus = false; // Hermes let go of the run's events (it keeps them ~5 min): watch its status instead
    for (;;) {
      if (!watchStatus) {
        try {
          for await (const ev of hermes().runEvents(runId, turn.seq)) {
            if (typeof ev.seq === "number") {
              if (turn.seq !== undefined && ev.seq <= turn.seq) continue; // already have it
              turn.seq = ev.seq;
            }
            handle(ev);
            saveSoon();
            if (ended) return "ended";
          }
        } catch (e) {
          if (e instanceof RunGoneError) watchStatus = true;
          else if (!CONNECTION_ERROR.test((e as Error).message ?? "")) throw e;
        }
      }
      // The stream ended without the run's end. Find out where the run stands.
      if (!(await waitForHermes(live, HERMES_WAIT_MS))) {
        if (live.stopRequested) { turn.status = "stopped"; ended = true; return "ended"; }
        throw new Error("terminated");
      }
      let info: RunInfo | null;
      try { info = await hermes().runInfo(runId); } catch (e) { if (e instanceof RunGoneError) return "gone"; throw e; }
      if (info && ["completed", "failed", "cancelled"].includes(info.status ?? "")) { finishFrom(info); return "ended"; }
      await sleep(watchStatus ? 3000 : 1000);
    }
  };

  // With several projects starting at once, Hermes can refuse a run that has done
  // nothing yet (its concurrency cap, or a dependency install another run started).
  // Such a run gets one more try a few seconds later; a run that did any work never does.
  const untouched = (attempt: number) =>
    attempt === 0 && !parts.length && !live.stopRequested && !live.discarded && Date.now() - live.started < 120_000;
  // A run Hermes lost in a restart starts again once on its own; an adopted run can't (its instructions are gone).
  let resumes = adopt ? 1 : 0;
  let input = text;
  let hist = history;
  let img = image;
  let imgs = images;
  let next = adopt;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        let runId = next;
        next = undefined;
        if (!runId) {
          runId = (await hermes().startRun({ input, conversationHistory: hist, instructions, image: img, images: imgs, model: live.model, provider: live.provider })).run_id;
          turn.seq = undefined;
          emit(live, { type: "start", run_id: runId });
        }
        live.runId = runId;
        turn.runId = runId;
        if (live.background) turn.background = true; else delete turn.background;
        ended = false;
        saveSoon(true); // the run id is on disk, so a Console restart can pick this run up
        if (live.stopRequested) void hermes().stopRun(runId).catch(() => {});

        if ((await follow(runId)) === "gone") {
          if (resumes > 0 || live.stopRequested || live.discarded) throw new Error("terminated");
          resumes++;
          const so = said();
          hist = [...history, { role: "user", content: text }, ...(so.trim() ? [{ role: "assistant" as const, content: so.slice(-8000) }] : [])];
          input = RESUME_PROMPT;
          img = undefined;
          imgs = undefined;
          if (so.trim() && !so.endsWith("\n")) { appendText("\n\n"); emit(live, { type: "text", text: "\n\n" }); }
          continue;
        }
        if (turn.status === "error" && untouched(attempt)) {
          turn.status = "streaming";
          turn.error = undefined;
          await sleep(8000);
          continue;
        }
        if (turn.status === "streaming") turn.status = live.stopRequested ? "stopped" : "done";
        // A general chat can hand tasks to projects (```handoff blocks): start each one there.
        if (turn.status === "done" && !live.project) handOff(turn, t.id);
      } catch (e) {
        const msg = (e as Error).message ?? "";
        // Hermes is down or restarting before this turn did anything: wait for it, then send again.
        if (!parts.length && !live.runId && CONNECTION_ERROR.test(msg) && Date.now() - live.started < HERMES_WAIT_MS
          && await waitForHermes(live, HERMES_WAIT_MS)) continue;
        if (untouched(attempt)) { await sleep(8000); continue; }
        turn.status = live.stopRequested ? "stopped" : "error";
        if (turn.status === "error") {
          if (CONNECTION_ERROR.test(msg)) {
            turn.error = `Lost the connection to ${agentName()} before this finished (Hermes restarted and didn't come back in time). Say “continue” to pick it up.`;
          } else {
            turn.error = modelErrorMessage(msg);
            recordModelRun(false, msg);
          }
        }
      }
      break;
    }
  } finally {
    if (image) forgetPanelShot(image, live.runId);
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
    // A thread (or a project's task) reports back to Main or the chat that handed it off, labelled with where it came from.
    // A thread reports back only for turns nobody watched start (started from Main, a forward, an answer sent from Main): a reply you typed in the thread stays there.
    const reports = !live.discarded && turn.status !== "stopped" && (live.project || (live.background && t.reportTo && t.reportTo !== t.id));
    if (reports) {
      try {
        const text = reportOf(turn);
        const report: Report = { ...(live.project ? { project: live.project } : {}), thread: t.id, title: t.title, text, ok: turn.status === "done", asks: turn.status === "done" && asksUser(replyText(turn)) };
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
    // Messages sent while this turn ran: the next one starts now.
    const next = queue.get(t.id);
    if (next?.length && !live.discarded && turn.status !== "stopped") {
      const [first, ...rest] = next;
      if (rest.length) queue.set(t.id, rest); else queue.delete(t.id);
      setTimeout(() => { try { startTurn({ text: first.text, threadId: t.id, instructions: first.instructions, background: first.background, model: first.model, provider: first.provider, queue: true, image: first.image, images: first.images }); } catch { /* dropped */ } }, 300);
    } else if (next && turn.status === "stopped") queue.delete(t.id); // Stop clears what was waiting too
  }
}

/** What's waiting to run in a chat after its current turn. */
export function queuedFor(threadId: string): string[] {
  return (queue.get(threadId) ?? []).map((q) => q.text);
}
export function clearQueue(threadId: string) { queue.delete(threadId); }

export { asksUser };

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
        instructions: "You are working on a task handed to you from the user's lead chat in Dark Horse. The user isn't watching this chat, " +
          "so finish the task fully on your own, then end with a short summary of what you did and anything you need from them. " +
          "Use your todo_list tool to plan anything with more than a couple of steps. Markdown renders. " +
          `(Handed off from chat ${from}.)`,
      });
      if (!res.ok) return block;
      started++;
      if (res.queued) return block;
      return "```handoff\nproject: " + project + "\nchat: " + res.live.threadId + "\ntask: " + task + "\n```";
    });
  }
  spinOff(turn, from);
}

const THREAD_BLOCK = /```thread[^\n]*\n([\s\S]*?)```/g;

/** How a thread started from Main is told to work. */
export function threadInstructions(agent: string, from: string, how: "assistant" | "forward" = "assistant") {
  return `You are ${agent}, working in a thread of Dark Horse. ` +
    (how === "forward" ? "The user forwarded something into this thread for you to work on. " : "You started this thread from the user's Main chat to do one piece of work. ") +
    "The user isn't watching it live, so finish the task fully on your own, then end with a short summary of what you did, where the results are, and anything you need from them. " +
    "Use your todo_list tool to plan anything with more than a couple of steps. Markdown renders. " +
    `(Reports back to chat ${from}.)`;
}

/**
 * Start the threads a Main reply asked for (```thread blocks, up to four), or
 * send more work to a thread that exists (`to: <id>`). Each block gets a
 * `chat:` line with the thread's id, so its card shows the thread live.
 */
export function spinOff(turn: Extract<ChatTurn, { role: "assistant" }>, from: string) {
  let started = 0;
  const agent = agentName();
  for (const part of turn.parts) {
    if (part.kind !== "text" || !part.text.includes("```thread")) continue;
    part.text = part.text.replace(THREAD_BLOCK, (block, body: string) => {
      const field = (k: string) => new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, "mi").exec(body)?.[1]?.trim();
      if (field("chat") || started >= 4) return block;
      const to = field("to")?.replace(/^chat:/, "");
      const title = field("title");
      const task = body.replace(/^\s*(title|to|chat)\s*:.*$/gim, "").replace(/^\s*task\s*:\s*/im, "").trim();
      if (!task) return block;
      const res = to && readThread(to)
        ? startTurn({ text: task, threadId: to, background: true, queue: true, instructions: threadInstructions(agent, from) })
        : startTurn({ text: task, title, background: true, reportTo: from, origin: "assistant", instructions: threadInstructions(agent, from) });
      if (!res.ok) return block;
      started++;
      const id = res.queued ? res.threadId : res.live.threadId;
      const name = readThread(id)?.title ?? title ?? titleFrom(task);
      return "```thread\n" + (to ? `to: ${id}\n` : "") + `title: ${name}\nchat: ${id}\ntask: ${task}\n` + "```";
    });
  }
}

function agentName(): string {
  try { return getConfig().agent_name || "your assistant"; } catch { return "your assistant"; }
}

export type ForwardTarget = { kind: "thread" } | { kind: "project"; id: string } | { kind: "chat"; id: string };

/**
 * Forward something (a reply, a message, a whole chat's gist) to a new thread,
 * into a project, or to a thread that's already going. The note says what to
 * do with it. Returns the chat it landed in.
 */
export function forward(opts: { text: string; note?: string; title?: string; from?: string; target: ForwardTarget }):
  { ok: true; threadId: string; queued: boolean } | { ok: false; status: number; error: string } {
  const agent = agentName();
  const from = opts.from && readThread(opts.from) ? readThread(opts.from)! : null;
  const quote = opts.text.trim().slice(0, 12_000);
  const imageIds = [...opts.text.matchAll(/\[Attached image #([a-z0-9-]+):[^\]]+\]/gi)].map((m) => m[1]);
  const images: string[] = [];
  let totalImageBytes = 0;
  for (const id of [...new Set(imageIds)]) {
    const item = readMedia(id);
    if (!item || item.kind !== "image") return { ok: false, status: 404, error: "An attached image is no longer available, so it can’t be forwarded. Reattach it and try again." };
    if (item.size > 12 * 1024 * 1024 || totalImageBytes + item.size > 24 * 1024 * 1024) {
      return { ok: false, status: 413, error: "Images over 12 MB each or 24 MB total can’t be forwarded yet." };
    }
    try {
      const data = readFileSync(mediaPath(item));
      if (data.length > 12 * 1024 * 1024 || totalImageBytes + data.length > 24 * 1024 * 1024) {
        return { ok: false, status: 413, error: "Images over 12 MB each or 24 MB total can’t be forwarded yet." };
      }
      totalImageBytes += data.length;
      images.push(`data:${item.mime};base64,${data.toString("base64")}`);
    } catch {
      return { ok: false, status: 404, error: "An attached image file is missing, so it can’t be forwarded." };
    }
  }
  if (!quote && !opts.note?.trim()) return { ok: false, status: 400, error: "Nothing to forward." };
  const ask = (opts.note?.trim() || "Take this and run with it: work out what it needs, do it, and report back.") +
    (quote ? `\n\nForwarded${from ? ` from “${from.title}”` : ""}:\n${quote.split("\n").map((l) => `> ${l}`).join("\n")}` : "");
  const reportTo = from && !from.project ? (from.reportTo && from.id !== leadThreadId() ? from.reportTo : from.id) : mainThreadId();
  const t = opts.target;
  // A name that reads well in the list: the one you gave, a short note, or where it came from.
  const note = opts.note?.trim().replace(/\s+/g, " ").replace(/[.!]+$/, "") ?? "";
  const title = opts.title?.trim() || (note ? (note.length <= 60 ? note : undefined) : from && from.id !== mainThreadId() ? `Follow-up: ${from.title}` : undefined);
  const res = t.kind === "chat"
    ? startTurn({ text: ask, threadId: t.id, queue: true, background: true, images, instructions: threadInstructions(agent, reportTo, "forward") })
    : startTurn({
        text: ask, title, background: true, reportTo, origin: "forward", images,
        ...(t.kind === "project" ? { project: t.id } : {}),
        instructions: threadInstructions(agent, reportTo, "forward"),
      });
  if (!res.ok) return res;
  return res.queued ? { ok: true, threadId: res.threadId, queued: true } : { ok: true, threadId: res.live.threadId, queued: false };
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
  if (!live) return;
  live.background = on;
  if (on) live.turn.background = true; else delete live.turn.background;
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
      report_to: r.reportTo,
      approval: r.status === "running" && !!r.approval ? true : undefined,
      queued: queue.get(r.threadId)?.length || undefined,
      status: r.status,
      started: r.started,
      ended: r.ended,
      doing: r.status !== "running" ? undefined : r.approval ? "Waiting for your approval" : current ? current.content : step ? stepDoing(step) : text ? "Writing the reply" : "Thinking",
      plan: total ? { done, total } : undefined,
      preview: text ? gist(text, 220) : undefined,
      asks: r.status === "done" && asksUser(replyText(r.turn)) ? true : undefined,
      error: r.turn.error,
    };
  });
}
