/**
 * Projects: separate workstreams the assistant runs side by side.
 *
 * Each project has its own chats, a working folder on this machine and its
 * own memory file. Every turn in a project's chat carries that project's
 * brief, folder and memory, and nothing from any other project, so two or
 * three projects can run at once without sharing state. The assistant keeps
 * the memory file up to date itself; you can edit it too.
 *
 * Stored in ~/.hermes/agentic-os/projects/<id>.json, memory next to it in
 * <id>.memory.md (override the folder with AGENTIC_OS_PROJECTS_DIR).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

export type Project = {
  id: string;
  name: string;
  /** What this project is for, in the user's words. Goes into every turn. */
  brief: string;
  /** Where the assistant keeps this project's files. */
  folder: string;
  /** Accent hue (0-359) for its dot and pane header. */
  hue: number;
  created: number;
  updated: number;
  archived?: boolean;
};

export type ProjectWithMemory = Project & { memory: string; memoryPath: string };

const DIR = process.env.AGENTIC_OS_PROJECTS_DIR ?? join(homedir(), ".hermes", "agentic-os", "projects");
/** New projects get a folder here unless you pick one. */
export const PROJECTS_HOME = join(homedir(), "Agentic OS Projects");
const ID = /^p[a-z0-9]{6,32}$/;
const HUES = [212, 152, 32, 280, 350, 190, 48, 120];
const MEMORY_CAP = 12_000;

function pathFor(id: string): string {
  if (!ID.test(id)) throw new Error("bad project id");
  return join(DIR, `${id}.json`);
}

export function memoryPath(id: string): string {
  if (!ID.test(id)) throw new Error("bad project id");
  return join(DIR, `${id}.memory.md`);
}

function write(p: string, data: string) {
  mkdirSync(DIR, { recursive: true });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, p);
}

export function slug(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Project";
}

export function readProject(id: string): Project | null {
  try { return JSON.parse(readFileSync(pathFor(id), "utf8")) as Project; } catch { return null; }
}

export function readMemory(id: string): string {
  try { return readFileSync(memoryPath(id), "utf8"); } catch { return ""; }
}

export function withMemory(p: Project): ProjectWithMemory {
  return { ...p, memory: readMemory(p.id), memoryPath: memoryPath(p.id) };
}

export function listProjects(includeArchived = false): Project[] {
  if (!existsSync(DIR)) return [];
  const out: Project[] = [];
  for (const f of readdirSync(DIR)) {
    if (!f.endsWith(".json")) continue;
    const p = readProject(f.slice(0, -5));
    if (p && (includeArchived || !p.archived)) out.push(p);
  }
  return out.sort((a, b) => a.created - b.created);
}

function cleanFolder(folder: string | undefined, name: string): string {
  const raw = folder?.trim().replace(/^~(?=$|[\\/])/, homedir());
  if (!raw) return join(PROJECTS_HOME, slug(name));
  if (!isAbsolute(raw)) throw new Error("Give the folder as a full path, like C:\\Users\\you\\Projects\\Site.");
  return resolve(raw);
}

export function createProject(input: { name: string; brief?: string; folder?: string }): Project {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new Error("Give the project a name.");
  const taken = listProjects(true);
  if (taken.some((p) => !p.archived && p.name.toLowerCase() === name.toLowerCase())) throw new Error(`You already have a project called “${name}”.`);
  const now = Date.now();
  const folder = cleanFolder(input.folder, name);
  mkdirSync(folder, { recursive: true });
  const p: Project = {
    id: `p${now.toString(36)}${randomBytes(3).toString("hex")}`,
    name,
    brief: (input.brief ?? "").trim().slice(0, 4000),
    folder,
    hue: HUES[taken.length % HUES.length],
    created: now,
    updated: now,
  };
  write(pathFor(p.id), JSON.stringify(p, null, 2));
  write(memoryPath(p.id), `# ${name}: project memory\n\nWhat ${name} has learned and decided so far. One fact per line.\n\n`);
  return p;
}

export function updateProject(id: string, patch: { name?: string; brief?: string; folder?: string; memory?: string; archived?: boolean }): Project {
  const p = readProject(id);
  if (!p) throw new Error("project not found");
  if (patch.name !== undefined) {
    const name = patch.name.trim().slice(0, 80);
    if (!name) throw new Error("Give the project a name.");
    p.name = name;
  }
  if (patch.brief !== undefined) p.brief = patch.brief.trim().slice(0, 4000);
  if (patch.folder !== undefined) {
    p.folder = cleanFolder(patch.folder, p.name);
    mkdirSync(p.folder, { recursive: true });
  }
  if (patch.archived !== undefined) p.archived = patch.archived;
  if (patch.memory !== undefined) write(memoryPath(id), patch.memory.slice(0, MEMORY_CAP * 4));
  p.updated = Date.now();
  write(pathFor(id), JSON.stringify(p, null, 2));
  return p;
}

/** Removes the project record and its memory. Its folder and files stay where they are. */
export function deleteProject(id: string): boolean {
  const p = pathFor(id);
  if (!existsSync(p)) return false;
  rmSync(p);
  rmSync(memoryPath(id), { force: true });
  return true;
}

/**
 * What a turn in this project's chat knows about it. Only this project: the
 * other projects' names, folders and memory never go along.
 */
export function projectInstructions(id: string): string {
  const p = readProject(id);
  if (!p) return "";
  let memory = readMemory(id).trim();
  if (memory.length > MEMORY_CAP) memory = `…(older lines trimmed)\n${memory.slice(-MEMORY_CAP)}`;
  const mem = memoryPath(id);
  return "\n\n" +
    `PROJECT: this chat belongs to the user's project “${p.name}”. The user runs several projects with you at once, each in its own workspace; ` +
    "stay inside this one. Don't use, change or bring up files, facts or work from any other project unless the user asks you to here.\n" +
    (p.brief ? `What this project is: ${p.brief}\n` : "") +
    `Working folder: ${p.folder}\n` +
    "Keep this project's files in that folder. Your terminal may start somewhere else, so give it full paths or cd into the folder first " +
    "(PowerShell: Set-Location -LiteralPath '<folder>'), and save anything you make for this project there unless the user names another place.\n" +
    `Project memory file: ${mem}\n` +
    "That file is this project's own memory, separate from your general memory about the user. When you learn a lasting fact about this project " +
    "(a decision, a name, a link, a credential's location, what's done and what's next), add it to that file as one short line before you finish. " +
    "Keep it tidy: update a line rather than repeating it. Don't put project details in your general memory.\n" +
    (memory ? `<project_memory>\n${memory}\n</project_memory>` : "The project memory is empty so far.");
}
