/**
 * Server side of the work checklist. Current Hermes streams a tool call's start and end without
 * its result, so the todo_list behind the checklist never reaches the Console that way. Hermes
 * does log every call (state.db, opened read-only here; an API run's session is named after the
 * run), so plans, and the full input and result behind "Show details", are read from there.
 */
import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import type { ChatStep, ChatTurn } from "./chats";
import { hasWholePlan, isPlanStep } from "./chat-steps";
import { RUN_ID } from "./turn-meta-format";
import { stateDbPath } from "./turn-meta";

type Row = { tool_name: string | null; tool_call_id: string | null; content: string | null };
export type StepRef = { tool: string; callId?: string; /** Which call of that tool in the reply, from 0. */ nth: number; /** How many calls of that tool the reply has. */ of?: number };

const MAX = 20_000;
const cut = (s: string) => (s.length > MAX ? `${s.slice(0, MAX)}\n… (${s.length - MAX} more characters)` : s);
/** Keys and passwords stay out of the page. */
const hide = (s: string) => s
  .replace(/\b(sk-|sk_|ghp_|gho_|github_pat_|xox[abps]-|AIza)[A-Za-z0-9_-]{12,}/g, "$1•••")
  .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi, "$1•••")
  .replace(/((?:api[_-]?key|token|password|passwd|secret)["']?\s*[:=]\s*["']?)[^\s"',&]{8,}/gi, "$1•••");

function open<T>(read: (db: Database.Database) => T): T | null {
  const path = stateDbPath();
  if (!existsSync(path)) return null;
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try { db.pragma("busy_timeout = 1500"); return read(db); } finally { db.close(); }
}

/** A run's results for one tool, in order. Hermes copies rows when it compacts a long chat: each call counts once. */
function rowsFor(db: Database.Database, runId: string, tool: string): Row[] {
  const rows = db.prepare("SELECT tool_name, tool_call_id, content FROM messages WHERE session_id = ? AND role = 'tool' AND tool_name = ? ORDER BY id").all(runId, tool) as Row[];
  const seen = new Set<string>();
  return rows.filter((r) => { if (!r.tool_call_id) return true; if (seen.has(r.tool_call_id)) return false; seen.add(r.tool_call_id); return true; });
}

function pick(rows: Row[], ref: StepRef): Row | undefined {
  const exact = ref.callId ? rows.find((r) => r.tool_call_id === ref.callId) : undefined;
  if (exact) return exact;
  // By position only when both sides agree on the count: never show another call's result.
  return ref.of === undefined || ref.of === rows.length ? rows[ref.nth] : undefined;
}

/** The whole plan a todo_list call answered with, or null while Hermes hasn't logged it. */
export function readPlanResult(runId: string, ref: StepRef): string | null {
  if (!RUN_ID.test(runId)) return null;
  const text = open((db) => pick(rowsFor(db, runId, ref.tool), ref)?.content ?? null);
  return text && hasWholePlan(text) ? text : null;
}

/** Fill in the plans of replies saved without them. Changes the turns it is given, never the file. */
export function fillPlans(turns: ChatTurn[]): void {
  const todo = turns.flatMap((t) => {
    if (t.role !== "assistant" || !t.runId || !RUN_ID.test(t.runId)) return [];
    const steps = t.parts.flatMap((p) => (p.kind === "step" && isPlanStep(p.step) ? [p.step] : []));
    return steps.some((s) => !hasWholePlan(s.output)) ? [{ runId: t.runId, steps }] : [];
  });
  if (!todo.length) return;
  try {
    open((db) => {
      for (const { runId, steps } of todo) {
        const byTool = new Map<string, ChatStep[]>();
        for (const s of steps) byTool.set(s.tool, [...(byTool.get(s.tool) ?? []), s]);
        for (const [tool, list] of byTool) {
          const rows = rowsFor(db, runId, tool);
          list.forEach((s, nth) => {
            if (s.status !== "done" || hasWholePlan(s.output)) return;
            const text = pick(rows, { tool, callId: s.callId, nth, of: list.length })?.content;
            if (text && hasWholePlan(text)) s.output = text;
          });
        }
      }
    });
  } catch { /* the reply still shows its steps */ }
}

type Call = { id?: string; call_id?: string; function?: { name?: string; arguments?: string } };

/** What went into a call, readable: the command or code itself, otherwise its fields. */
function inputText(raw: string): string {
  try {
    const a = JSON.parse(raw) as Record<string, unknown>;
    const main = a.command ?? a.code;
    if (typeof main === "string") return main;
    return Object.entries(a).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
  } catch { return raw; }
}

/** Everything about one call, for "Show details". */
export function readStep(runId: string, ref: StepRef): { input?: string; output?: string } {
  if (!RUN_ID.test(runId)) return {};
  return open((db) => {
    const row = pick(rowsFor(db, runId, ref.tool), ref);
    if (!row) return {};
    let input: string | undefined;
    if (row.tool_call_id) {
      const said = db.prepare("SELECT tool_calls FROM messages WHERE session_id = ? AND role = 'assistant' AND tool_calls IS NOT NULL AND instr(tool_calls, ?) > 0 LIMIT 1").get(runId, row.tool_call_id) as { tool_calls: string } | undefined;
      try {
        const call = (JSON.parse(said?.tool_calls ?? "[]") as Call[]).find((c) => c.id === row.tool_call_id || c.call_id === row.tool_call_id);
        if (call?.function?.arguments) input = inputText(call.function.arguments);
      } catch { /* the preview stands in */ }
    }
    return { input: input && hide(cut(input)), output: row.content ? hide(cut(row.content)) : undefined };
  }) ?? {};
}
