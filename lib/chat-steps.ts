/**
 * Turn Hermes tool calls into something a person can follow: a live plan
 * (from the todo_list tool) and a plain-language label for every step.
 * Browser-safe.
 */
import type { ChatStep } from "./chats";

export type PlanStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type PlanItem = { id: string; content: string; status: PlanStatus };

const TODO_ITEM = /\{"id":\s*"((?:[^"\\]|\\.)*)",\s*"content":\s*"((?:[^"\\]|\\.)*)",\s*"status":\s*"(pending|in_progress|completed|cancelled)"/g;

const unescape = (s: string) => { try { return JSON.parse(`"${s}"`) as string; } catch { return s; } };

/** A todo_list call (older saved steps have no tool name, so look at the result too). */
export function isPlanStep(s: ChatStep): boolean {
  return s.tool === "todo_list" || s.tool === "todo" || /^\{"todos":/.test(s.output ?? "");
}

/** Hermes looking up its own tool list: not worth showing. */
export function isHousekeeping(s: ChatStep): boolean {
  return /^tools?_(describe|search|load|list|lookup)$/.test(s.tool ?? "")
    || (/^\{"tools":\s*\{/.test(s.output ?? "") && (!s.tool || s.tool === "tool"));
}

/**
 * The plan as it stands after these steps. Each todo_list result carries the
 * whole list, but Hermes cuts previews at 500 characters, so items are read
 * one by one and merged by id: a cut-off result still updates what it shows.
 */
export function planFrom(steps: ChatStep[]): PlanItem[] | null {
  const order: string[] = [];
  const byId = new Map<string, PlanItem>();
  let seen = false;
  for (const s of steps) {
    if (!isPlanStep(s) || !s.output) continue;
    seen = true;
    for (const m of s.output.matchAll(TODO_ITEM)) {
      const id = unescape(m[1]);
      if (!byId.has(id)) order.push(id);
      byId.set(id, { id, content: unescape(m[2]), status: m[3] as PlanStatus });
    }
  }
  if (!seen || !order.length) return null;
  return order.map((id) => byId.get(id)!);
}

/**
 * Which plan item each tool call was made for: the item that was in progress
 * when the call ran (the latest one, if the plan moved on without starting
 * another). Steps from before the plan existed stay unassigned.
 */
export function stepsByPlanItem(steps: ChatStep[]): Map<ChatStep, string> {
  const out = new Map<ChatStep, string>();
  let current: string | null = null;
  for (const s of steps) {
    if (isPlanStep(s)) {
      let active: string | null = null;
      for (const m of (s.output ?? "").matchAll(TODO_ITEM)) if (m[3] === "in_progress") active = unescape(m[1]);
      if (active) current = active;
      continue;
    }
    if (current && !isHousekeeping(s)) out.set(s, current);
  }
  return out;
}

/** A finished tool call whose result says it failed (non-zero exit, an error, success: false). Results are cut at 500 characters, so this can miss some. */
export function stepFailed(s: ChatStep): boolean {
  const o = s.output ?? "";
  if (s.status !== "done" || !o.startsWith("{")) return false;
  return /"exit_code":\s*-?[1-9]/.test(o) || /"success":\s*false/.test(o) || /"status":\s*"(error|failed)"/.test(o) || /^\{\s*"error":\s*"/.test(o);
}

/** "12 steps · 8.4s" for a run of tool calls. */
export function stepsSummary(steps: ChatStep[]): string {
  const ms = steps.reduce((t, s) => t + (s.ended ? s.ended - s.started : 0), 0);
  const n = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  return ms > 0 ? `${n} · ${ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`}` : n;
}

export function planProgress(plan: PlanItem[]) {
  const done = plan.filter((p) => p.status === "completed").length;
  const active = plan.filter((p) => p.status !== "cancelled").length;
  const current = plan.find((p) => p.status === "in_progress") ?? null;
  return { done, total: active, current, index: current ? plan.indexOf(current) + 1 : done };
}

const BROWSER: Record<string, string> = {
  navigate: "Opened a page", snapshot: "Read the page", click: "Clicked on the page", type: "Typed on the page",
  scroll: "Scrolled the page", back: "Went back a page", press: "Pressed a key", get_images: "Collected the page's images",
  vision: "Looked at the page", console: "Checked the page's console", dialog: "Answered a page dialog", exec: "Used the browser",
  cdp: "Used the browser", vault_list: "Checked saved logins", vault_unlock: "Unlocked saved logins", vault_fill: "Filled in a saved login",
  vault_save_login: "Saved a login", vault_enter_code: "Entered a sign-in code",
};

const LABELS: Record<string, string> = {
  terminal: "Ran a command", process_manage: "Managed a background process",
  read_file: "Read a file", write_file: "Wrote a file", patch: "Edited a file", search_files: "Searched files",
  web_search: "Searched the web", web_extract: "Read a web page",
  vision_analyze: "Looked at an image", image_generate: "Made an image",
  skills_list: "Checked its skills", skill_view: "Opened a skill", skill_manage: "Updated a skill",
  memory: "Used its memory", session_search: "Searched past chats",
  execute_code: "Ran some code", delegate_task: "Handed part of the work to a helper",
  cronjob_manage: "Set up a scheduled job", text_to_speech: "Spoke out loud",
  manage_connections: "Checked connected accounts", computer_use: "Used the computer",
  todo_list: "Updated the plan", todo: "Updated the plan",
};

/** A short, plain sentence for what a step did (or is doing, while it runs). */
export function stepLabel(s: ChatStep): string {
  const t = s.tool ?? "";
  if (isHousekeeping(s)) return "Loaded its tools";
  if (isPlanStep(s)) return "Updated the plan";
  if (LABELS[t]) {
    if (t === "memory" && /^(add|save|remember|replace)/i.test(s.input ?? "")) return "Saved something to memory";
    return LABELS[t];
  }
  if (t.startsWith("browser_")) return BROWSER[t.slice(8)] ?? "Used the browser";
  if (t.startsWith("kanban_")) return "Updated the task board";
  if (t.startsWith("ha_")) return "Used smart home";
  const mcp = /^mcp_([a-z0-9-]+)_(.+)$/i.exec(t);
  if (mcp) return `Used ${mcp[1]}: ${mcp[2].replace(/_/g, " ")}`;
  if (!t || t === "tool") {
    // Steps saved before the tool-name fix: guess from what came back.
    const out = s.output ?? "";
    if (/"exit_code":/.test(out)) return "Ran a command";
    if (/^https?:\/\//.test(s.input ?? "")) return "Opened a page";
    return "Worked on a step";
  }
  return t.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Present-tense version for the live status line ("Running a command…"). */
export function stepDoing(s: ChatStep): string {
  const past = stepLabel(s);
  const map: [RegExp, string][] = [
    [/^Ran /, "Running "], [/^Read /, "Reading "], [/^Wrote /, "Writing "], [/^Edited /, "Editing "],
    [/^Searched /, "Searching "], [/^Looked at /, "Looking at "], [/^Made /, "Making "], [/^Checked /, "Checking "],
    [/^Opened /, "Opening "], [/^Updated /, "Updating "], [/^Used /, "Using "], [/^Clicked /, "Clicking "],
    [/^Typed /, "Typing "], [/^Scrolled /, "Scrolling "], [/^Went back /, "Going back "], [/^Pressed /, "Pressing "],
    [/^Collected /, "Collecting "], [/^Handed /, "Handing "], [/^Set up /, "Setting up "], [/^Saved /, "Saving "],
    [/^Managed /, "Managing "], [/^Loaded /, "Loading "], [/^Spoke /, "Speaking "], [/^Filled /, "Filling "],
    [/^Entered /, "Entering "], [/^Answered /, "Answering "], [/^Unlocked /, "Unlocking "], [/^Worked on /, "Working on "],
  ];
  for (const [re, to] of map) if (re.test(past)) return past.replace(re, to);
  return past;
}

/** The part of the input worth showing next to the label: a command, a path, a URL, a query. */
export function stepDetail(s: ChatStep): string {
  if (isPlanStep(s) || isHousekeeping(s)) return "";
  return (s.input ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
}
