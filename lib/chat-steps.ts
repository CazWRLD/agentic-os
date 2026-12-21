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

/** A todo_list result that arrived whole (Hermes leaves it out, or cuts it at 500 characters). */
export function hasWholePlan(output?: string): boolean {
  if (!output) return false;
  try { return Array.isArray((JSON.parse(output) as { todos?: unknown }).todos); } catch { return false; }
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
  if (s.error) return true;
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
export function stepDoing(s: ChatStep, past = stepLabel(s)): string {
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

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const fileIn = (s?: string) => /([^\\/\s"']+\.[A-Za-z0-9]{1,8})(?:\s+L\d.*)?$/.exec((s ?? "").trim())?.[1];
const hostIn = (s?: string) => /^https?:\/\/(?:www\.)?([^/\s:?#]+)/.exec((s ?? "").trim())?.[1];

/** The line a single step gets in the checklist: its label, naming the file, site or search when that reads well. Never a command. */
export function stepTitle(s: ChatStep): string {
  const t = s.tool ?? "", input = (s.input ?? "").replace(/\s+/g, " ").trim();
  let past = stepLabel(s);
  const file = fileIn(s.input), host = hostIn(s.input);
  if (file && t === "read_file") past = `Read ${file}`;
  else if (file && t === "write_file") past = `Wrote ${file}`;
  else if (file && t === "patch") past = `Edited ${file}`;
  else if (t === "web_search" && input) past = `Searched the web for “${clip(input)}”`;
  else if (host && t === "web_extract") past = `Read a page on ${host}`;
  else if (host && t === "browser_navigate") past = `Opened ${host}`;
  if (s.status === "running") return stepDoing(s, past);
  return past;
}

const MANY: Record<string, (n: number) => string> = {
  terminal: (n) => `Ran ${n} commands`, execute_code: (n) => `Ran code ${n} times`,
  read_file: (n) => `Read ${n} files`, write_file: (n) => `Wrote ${n} files`, patch: (n) => `Made ${n} edits`,
  search_files: (n) => `Searched files ${n} times`, web_search: (n) => `Searched the web ${n} times`,
  web_extract: (n) => `Read ${n} web pages`, vision_analyze: (n) => `Looked at ${n} images`, skill_view: (n) => `Opened ${n} skills`,
};

export type CheckRow = { key: string; label: string; state: "done" | "running" | "pending" | "failed" | "cancelled"; steps: ChatStep[] };

/**
 * A reply's work as checklist lines. With a plan: its items, each holding the calls made for it.
 * Without one: the calls themselves, back-to-back calls of one kind sharing a line. Null: no work to show.
 */
export function checklistFrom(steps: ChatStep[], live: boolean): { rows: CheckRow[]; planned: boolean } | null {
  const real = steps.filter((s) => !isPlanStep(s) && !isHousekeeping(s));
  const plan = planFrom(steps);
  if (plan) {
    const owner = stepsByPlanItem(steps);
    const rows: CheckRow[] = plan.map((p) => ({
      key: p.id, label: p.content, steps: real.filter((s) => owner.get(s) === p.id),
      // An item left open when the reply ended was not finished: it goes back to an empty circle.
      state: p.status === "completed" ? "done" : p.status === "cancelled" ? "cancelled" : p.status === "in_progress" && live ? "running" : "pending",
    }));
    const before = real.filter((s) => !owner.has(s));
    if (before.length) rows.unshift({ key: "before", label: "Get ready", steps: before, state: live && before.some((s) => s.status === "running") ? "running" : "done" });
    return { rows, planned: true };
  }
  const rows: CheckRow[] = [];
  real.forEach((s, i) => {
    const last = rows[rows.length - 1];
    if (last && last.steps[0].tool === s.tool) last.steps.push(s);
    else rows.push({ key: `s${i}`, label: "", state: "done", steps: [s] });
  });
  for (const r of rows) {
    const n = r.steps.length, now = r.steps.find((s) => s.status === "running");
    r.state = now ? "running" : stepFailed(r.steps[n - 1]) ? "failed" : "done";
    r.label = now ? stepTitle(now) : n === 1 ? stepTitle(r.steps[0]) : MANY[r.steps[0].tool]?.(n) ?? `${stepLabel(r.steps[0])}, ${n} times`;
  }
  return rows.length ? { rows, planned: false } : null;
}
