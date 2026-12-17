/**
 * Thread search with slash filters (reel 1's "/talks /paid" search box): free text plus
 * tokens like `/running /waiting /done /failed /stopped /idle /resolved /project`.
 * Pure, so scripts/test_thread_filter.mjs can run it under plain Node.
 */

export type FilterRow = {
  title: string;
  sub?: string;
  projectName?: string;
  project?: string;
  state: string;
  resolved?: boolean;
};

export type ThreadFilter = { text: string; tags: string[]; unknown: string[]; active: boolean };

/** Each token and the aliases that mean it. */
export const SLASH_TAGS: Record<string, string[]> = {
  running: ["running", "working", "live"],
  waiting: ["waiting", "needs", "asks", "ask"],
  done: ["done", "ready", "finished"],
  failed: ["failed", "error", "broken"],
  stopped: ["stopped"],
  idle: ["idle"],
  resolved: ["resolved", "closed"],
  project: ["project", "projects"],
};

const ALIAS: Record<string, string> = Object.fromEntries(
  Object.entries(SLASH_TAGS).flatMap(([tag, names]) => names.map((n) => [n, tag])),
);

export function parseThreadFilter(q: string): ThreadFilter {
  const tags: string[] = [];
  const unknown: string[] = [];
  const words: string[] = [];
  for (const w of q.trim().split(/\s+/).filter(Boolean)) {
    if (w.startsWith("/") && w.length > 1) {
      const tag = ALIAS[w.slice(1).toLowerCase()];
      if (tag) { if (!tags.includes(tag)) tags.push(tag); }
      else unknown.push(w);
    } else words.push(w);
  }
  const text = words.join(" ").toLowerCase();
  return { text, tags, unknown, active: Boolean(text || tags.length) };
}

function hasTag(r: FilterRow, tag: string): boolean {
  switch (tag) {
    case "running": return r.state === "working";
    case "waiting": return r.state === "needs_you";
    case "done": return r.state === "done" || r.state === "ready";
    case "failed": return r.state === "failed";
    case "stopped": return r.state === "stopped";
    case "idle": return !r.resolved && r.state !== "working" && r.state !== "needs_you";
    case "resolved": return Boolean(r.resolved);
    case "project": return Boolean(r.project);
    default: return true;
  }
}

/** Text matches title, status line or project name; tags of different kinds all have to hold,
 *  state tags (running, waiting, done, failed, stopped) match any one of them. */
export function threadMatches(r: FilterRow, f: ThreadFilter): boolean {
  if (f.text) {
    const hay = `${r.title}\n${r.sub ?? ""}\n${r.projectName ?? ""}`.toLowerCase();
    if (!hay.includes(f.text)) return false;
  }
  const states = f.tags.filter((t) => ["running", "waiting", "done", "failed", "stopped"].includes(t));
  if (states.length && !states.some((t) => hasTag(r, t))) return false;
  return f.tags.filter((t) => !states.includes(t)).every((t) => hasTag(r, t));
}
