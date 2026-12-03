/**
 * Chat threads for the Console's Chat page.
 *
 * Each thread is one JSON file in ~/.hermes/agentic-os/chats/<id>.json
 * (override with AGENTIC_OS_CHATS_DIR). The Console only stores what it showed
 * you: the turns, the tool steps Hermes reported and how each turn ended.
 * Hermes keeps its own memory and session history; this is the Console's view.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { readProject } from "./projects";

const projectLabel = (id: string) => { const p = readProject(id); return p ? `the project “${p.name}”` : "a project"; };

export type ChatStep = {
  tool: string;
  /** What Hermes said the tool was doing when it started (args, URL, query). */
  input?: string;
  /** What Hermes said when it finished. */
  output?: string;
  status: "running" | "done";
  started: number;
  ended?: number;
};

/** An assistant turn is an ordered mix of text and tool steps, as they happened. */
export type ChatPart = { kind: "text"; text: string } | { kind: "step"; step: ChatStep };

export type ChatTurn =
  | { role: "user"; content: string; at: number }
  | {
      role: "assistant";
      parts: ChatPart[];
      at: number;
      status: "streaming" | "done" | "stopped" | "error";
      error?: string;
      usage?: { input_tokens: number; output_tokens: number };
      /** A report relayed from a project's chat (the lead chat collects these). */
      from?: { project: string; thread: string; title: string; /** It ends by asking the user something. */ asks?: boolean };
    };

export type ChatThread = {
  id: string; title: string; created: number; updated: number; turns: ChatTurn[];
  /** The project this chat belongs to (lib/projects.ts). None: a general chat. */
  project?: string;
  /** A project chat started by a handoff: the general chat it reports back to (else the lead chat). */
  reportTo?: string;
};
export type ChatSummary = { id: string; title: string; updated: number; turns: number; project?: string };

const DIR = process.env.AGENTIC_OS_CHATS_DIR ?? join(homedir(), ".hermes", "agentic-os", "chats");
const ID = /^[a-z0-9]{6,32}$/;

function pathFor(id: string): string {
  if (!ID.test(id)) throw new Error("bad thread id");
  return join(DIR, `${id}.json`);
}

export function newThreadId(): string {
  return Date.now().toString(36) + randomBytes(4).toString("hex");
}

export function titleFrom(text: string): string {
  const line = text.replace(/\[Attached [^\]]*\]/g, "").replace(/\[Reading: [^\]]*\]/g, "").replace(/^> .*$/gm, "").replace(/\(Open the attached files[^)]*\)/g, "").replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57)}…` : line || "New chat";
}

export function readThread(id: string): ChatThread | null {
  try {
    return JSON.parse(readFileSync(pathFor(id), "utf8")) as ChatThread;
  } catch {
    return null;
  }
}

export function saveThread(t: ChatThread): void {
  mkdirSync(DIR, { recursive: true });
  const p = pathFor(t.id);
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(t), { mode: 0o600 });
  renameSync(tmp, p);
}

export function deleteThread(id: string): boolean {
  const p = pathFor(id);
  if (!existsSync(p)) return false;
  rmSync(p);
  return true;
}

/**
 * Chats newest first. `project`: only that project's chats; null: only general
 * chats (no project); undefined: all of them.
 */
export function listThreads(limit = 100, project?: string | null): ChatSummary[] {
  if (!existsSync(DIR)) return [];
  const out: ChatSummary[] = [];
  for (const f of readdirSync(DIR)) {
    if (!f.endsWith(".json")) continue;
    const t = readThread(f.slice(0, -5));
    if (!t) continue;
    if (project === null ? !!t.project : project !== undefined && t.project !== project) continue;
    out.push({ id: t.id, title: t.title, updated: t.updated, turns: t.turns.length, project: t.project });
  }
  return out.sort((a, b) => b.updated - a.updated).slice(0, limit);
}

/** Plain-text history for Hermes: user text and the assistant's final words, newest last. */
export function historyFor(t: ChatThread, maxTurns = 20): Array<{ role: "user" | "assistant"; content: string }> {
  return t.turns
    .map((turn) =>
      turn.role === "user"
        ? { role: "user" as const, content: turn.content }
        : {
            role: "assistant" as const,
            content: (turn.from ? `[Report from ${projectLabel(turn.from.project)}, chat “${turn.from.title}”] ` : "") + turn.parts.filter((p): p is { kind: "text"; text: string } => p.kind === "text").map((p) => p.text).join(""),
          },
    )
    .filter((m) => m.content.trim())
    .slice(-maxTurns)
    .map((m) => ({ ...m, content: m.content.slice(0, 8000) }));
}

/**
 * The lead chat: one general chat where reports from every project land, each
 * labelled with the project chat it came from. Created the first time a project
 * reports; its id is kept in lead.json next to the chats.
 */
const LEAD = join(DIR, "lead.json");

export function leadThreadId(create = false): string | null {
  try {
    const { id } = JSON.parse(readFileSync(LEAD, "utf8")) as { id: string };
    if (id && readThread(id)) return id;
  } catch { /* none yet */ }
  if (!create) return null;
  const now = Date.now();
  const t: ChatThread = { id: newThreadId(), title: "Lead: project reports", created: now, updated: now, turns: [] };
  saveThread(t);
  writeFileSync(LEAD, JSON.stringify({ id: t.id }), { mode: 0o600 });
  return t.id;
}

export type Report = { project: string; thread: string; title: string; text: string; ok: boolean; asks?: boolean };

/**
 * Add a project's report to a general chat: the one that handed the task off,
 * else the lead chat. Returns false (nothing written) when that chat is
 * mid-turn, so the caller can deliver it once the turn is saved.
 */
export function relayReport(report: Report, to: string | undefined, busy: (id: string) => boolean): { to: string; done: boolean } | null {
  const id = (to && readThread(to) ? to : null) ?? leadThreadId(true);
  const t = id ? readThread(id) : null;
  if (!t) return null;
  if (busy(t.id)) return { to: t.id, done: false };
  const now = Date.now();
  t.turns.push({ role: "assistant", at: now, status: report.ok ? "done" : "error", parts: report.text ? [{ kind: "text", text: report.text }] : [],
    ...(report.ok ? {} : { error: "This task didn't finish." }), from: { project: report.project, thread: report.thread, title: report.title, ...(report.asks ? { asks: true } : {}) } });
  t.updated = now;
  saveThread(t);
  return { to: t.id, done: true };
}
