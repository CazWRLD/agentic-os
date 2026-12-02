/**
 * Plain-language finder for skills and tools. Browser-safe (no fs).
 *
 * People search by what they want done ("upload a photo", "send an invoice"),
 * not by skill name. Each word in the query is widened with related words,
 * and every skill is sorted into one or more task groups by what it does.
 */

export type FindableSkill = { name: string; suite: string; description: string };

export type TaskAction = { label: string; href: string };
export type Task = { id: string; label: string; hint: string; words: string[]; actions?: TaskAction[] };

export const TASKS: Task[] = [
  {
    id: "photos", label: "Photos & images", hint: "Upload, find, look at or make pictures",
    words: ["photo", "image", "picture", "pic", "vision", "screenshot", "gif", "thumbnail", "infographic", "camera", "jpg", "jpeg", "png", "illustration", "logo", "visual"],
    actions: [
      { label: "Upload a photo for a breakdown", href: "/media" },
      { label: "Send a photo to Chat", href: "/chat?attach=1" },
      { label: "Search my photos", href: "/library" },
    ],
  },
  {
    id: "video", label: "Video & audio", hint: "Clips, music, voice and transcripts",
    words: ["video", "audio", "music", "song", "voice", "podcast", "transcri", "animation", "spectrogram", "ffmpeg", "youtube", "clip", "speech", "sound"],
    actions: [{ label: "Upload a video for a breakdown", href: "/media" }],
  },
  {
    id: "email", label: "Email & messages", hint: "Inbox, outreach, replies and DMs",
    words: ["email", "inbox", "gmail", "outreach", "imessage", "message", "telegram", "reply", "follow up", "newsletter", "sms", "slack", "discord"],
    actions: [{ label: "Open Inbox", href: "/inbox" }],
  },
  {
    id: "content", label: "Writing & social", hint: "Posts, articles, captions and copy",
    words: ["linkedin", "twitter", "tweet", "post", "content", "blog", "article", "social", "caption", "hook", "seo", "copy", "write", "humaniz", "newsletter", "landing"],
  },
  {
    id: "research", label: "Research & web", hint: "Look things up, competitors, teardowns",
    words: ["research", "competitor", "search", "web", "teardown", "reverse engineer", "scrape", "intel", "market", "wiki", "arxiv", "paper", "browse", "learn", "study", "read", "internet", "quiz", "tutorial", "course"],
    actions: [{ label: "Open the Learning Station", href: "/chat?learn=1" }, { label: "Open Teardowns", href: "/teardowns" }],
  },
  {
    id: "sales", label: "Sales & customers", hint: "Pipeline, prospects, deals and feedback",
    words: ["sales", "deal", "prospect", "pipeline", "crm", "customer", "feedback", "lead", "win loss", "pricing", "proposal", "offer", "client", "churn", "retention"],
  },
  {
    id: "money", label: "Money & documents", hint: "Invoices, PDFs, sheets and contracts",
    words: ["invoice", "finance", "budget", "expense", "tax", "accounting", "contract", "legal", "pdf", "docx", "xlsx", "spreadsheet", "excel", "word", "powerpoint", "pptx", "runway"],
  },
  {
    id: "planning", label: "Planning & schedule", hint: "Calendar, briefs, specs and notes",
    words: ["calendar", "schedule", "standup", "brief", "plan", "prd", "spec", "notes", "todo", "kanban", "meeting", "goal", "weekly", "daily", "reminder", "cron"],
    actions: [{ label: "Open Automations", href: "/automations" }],
  },
  {
    id: "code", label: "Code & building", hint: "Apps, repos, agents and fixes",
    words: ["code", "github", "pull request", "build", "deploy", "debug", "test", "repo", "software", "agent", "mcp", "claude code", "codex", "app", "api", "devops"],
    actions: [{ label: "Open Sessions", href: "/sessions" }],
  },
];

/** Extra words a query word should also match. */
const RELATED: Record<string, string[]> = {
  upload: ["upload", "attach", "media", "file", "import", "drop"],
  attach: ["attach", "upload", "file"],
  photo: ["photo", "image", "picture", "pic", "vision", "camera", "screenshot"],
  picture: ["photo", "image", "picture", "vision"],
  pic: ["photo", "image", "picture"],
  image: ["image", "photo", "picture", "vision", "visual"],
  look: ["vision", "analyze", "inspect", "view"],
  make: ["generat", "create", "build", "write", "draft"],
  create: ["generat", "create", "build", "make"],
  generate: ["generat", "create", "make"],
  find: ["search", "find", "lookup", "locate"],
  mail: ["email", "gmail", "inbox"],
  email: ["email", "gmail", "inbox", "outreach"],
  text: ["sms", "imessage", "message"],
  post: ["post", "social", "linkedin", "twitter", "content"],
  money: ["invoice", "finance", "budget", "expense", "payment"],
  bill: ["invoice", "payment"],
  meeting: ["calendar", "meeting", "schedule"],
  video: ["video", "clip", "animation", "youtube"],
  music: ["music", "song", "audio"],
  website: ["web", "site", "landing", "page", "html"],
  site: ["web", "site", "landing", "page"],
  doc: ["docx", "document", "pdf", "notes"],
  slides: ["powerpoint", "pptx", "deck", "slide"],
  deck: ["powerpoint", "pptx", "deck", "slide"],
  competitor: ["competitor", "rival", "market"],
};

/** Verbs that say how, not what: they rank results but never qualify one alone. */
const WEAK = new Set(["upload", "attach", "make", "create", "generate", "find", "look", "write", "build", "get", "use", "run", "open", "show", "see", "do", "check"]);

const STOP = new Set(["send", "a", "an", "the", "my", "to", "for", "i", "want", "how", "do", "can", "of", "and", "with", "me", "some", "on", "in", "it", "is", "please", "help", "need", "something", "that", "this", "from", "into", "you"]);

const norm = (s: string) => s.toLowerCase().replace(/[-_/]+/g, " ");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Word-start match, so "post" hits "posts" but not "compost". */
const starts = (w: string) => new RegExp(`(^|[^a-z0-9])${esc(w)}`);

const taskRes = TASKS.map((t) => ({ t, re: new RegExp(`(^|[^a-z0-9])(${t.words.map(esc).join("|")})`) }));

export function tasksFor(s: FindableSkill): string[] {
  const hay = norm(`${s.name} ${s.description}`);
  return taskRes.filter(({ re }) => re.test(hay)).map(({ t }) => t.id);
}

export function skillsForTask<T extends FindableSkill>(skills: T[], id: string): T[] {
  return skills.filter((s) => tasksFor(s).includes(id)).sort((a, b) => a.name.localeCompare(b.name));
}

/** Query words with stop words dropped; "photos" also tries "photo". */
export function queryWords(q: string): string[] {
  return norm(q).split(/\s+/).filter((w) => w && !STOP.has(w));
}

function widen(w: string): string[] {
  const base = w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w;
  return [...new Set([w, base, ...(RELATED[w] ?? []), ...(RELATED[base] ?? [])])];
}

/** Score one item against the query: 0 means no match. Name hits count most. */
export function scoreText(q: string, name: string, rest: string): number {
  const words = queryWords(q);
  if (!words.length) return 0;
  const n = norm(name);
  const r = norm(rest);
  const whole = norm(q.trim());
  let score = n === whole ? 20 : n.startsWith(whole) ? 10 : n.includes(whole) ? 6 : 0;
  let hits = 0;
  let strong = 0;
  const anyStrong = words.some((w) => !WEAK.has(w));
  for (const w of words) {
    const exact = starts(w);
    const wide = widen(w).map(starts);
    let s = 0;
    if (exact.test(n)) s = 5;
    else if (wide.some((re) => re.test(n))) s = 3;
    else if (exact.test(r)) s = 2;
    else if (wide.some((re) => re.test(r))) s = 1;
    if (s) { hits++; if (!WEAK.has(w)) strong++; }
    score += s;
  }
  if (!hits || (anyStrong && !strong && score < 6)) return 0;
  // Reward items that match more of the words the person typed.
  return score + (hits === words.length ? 4 : 0);
}

export function findSkills<T extends FindableSkill>(skills: T[], q: string): T[] {
  return skills
    .map((s) => ({ s, score: scoreText(q, s.name, `${s.suite} ${s.description}`) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name))
    .map((x) => x.s);
}

/** Task groups the query points at ("upload a photo" → Photos & images). */
export function findTasks(q: string): Task[] {
  const words = queryWords(q);
  if (!words.length) return [];
  return TASKS.filter((t) => {
    const hay = norm(`${t.label} ${t.words.join(" ")} ${(t.actions ?? []).map((a) => a.label).join(" ")}`);
    return words.some((w) => !WEAK.has(w) && [w, w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w].some((x) => starts(x).test(hay)))
      || (words.every((w) => WEAK.has(w)) && words.some((w) => starts(w).test(hay)));
  });
}

/** Drop duplicate skills that appear in two suites under the same name. */
export function uniqueSkills<T extends FindableSkill>(skills: T[]): T[] {
  const seen = new Set<string>();
  return skills.filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)));
}

export const runSkillPrompt = (name: string) => `Use your ${name} skill. First tell me what you need from me.`;
