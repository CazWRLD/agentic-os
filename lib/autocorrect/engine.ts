/**
 * Autocorrect engine: pure functions, no DOM.
 *
 * Decides whether a finished word is a typo, and what it should become. It is
 * built to stay out of the way: it only fixes a word when one answer clearly
 * wins, and otherwise offers a suggestion or does nothing.
 *
 * Word list: public/autocorrect/words-en.txt, one word per line, most common
 * first. It comes from SymSpell's English frequency dictionary
 * (github.com/wolfgarbe/SymSpell, MIT licence).
 */

export type Dict = { rank: Map<string, number> };

export type Verdict =
  | { kind: "fix"; to: string }
  | { kind: "suggest"; to: string }
  | null;

export type CheckContext = {
  /** The word starts a sentence, so a leading capital is not a proper noun. */
  sentenceStart: boolean;
  /** Words the person uses that are not in the dictionary. Lowercase. */
  learned: Set<string>;
  /** The assistant's name, e.g. "Celeste". Typos of it are fixed to it. */
  agentName?: string;
};

export function buildDict(text: string): Dict {
  const rank = new Map<string, number>();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const w = lines[i].trim();
    if (w && !rank.has(w)) rank.set(w, i + 1);
  }
  for (const w of TECH_WORDS) rank.set(w, Math.min(rank.get(w) ?? Infinity, 20000));
  return { rank };
}

/**
 * Typos that are fixed straight away, no dictionary search. Covers short words
 * (which the dictionary search leaves alone) and missing apostrophes.
 */
export const TYPO_MAP: Record<string, string> = {
  // short words
  teh: "the", hte: "the", fo: "for", fro: "for", adn: "and", nad: "and", si: "is",
  yuo: "you", yoru: "your", cna: "can", acn: "can", nto: "not", taht: "that", thta: "that",
  waht: "what", wiht: "with", wtih: "with", jsut: "just", juts: "just", ahve: "have", hvae: "have",
  hav: "have", knwo: "know", konw: "know", nwo: "now", hwo: "how", whne: "when", wehn: "when",
  tihs: "this", htis: "this", thsi: "this", wnat: "want", soem: "some", mkae: "make", amke: "make",
  yse: "yes", thnk: "think", thign: "thing", thnks: "thanks", tahnks: "thanks",
  shoudl: "should", woudl: "would", coudl: "could", ohter: "other", peopel: "people",
  // contractions
  i: "I", im: "I'm", ive: "I've", dont: "don't", cant: "can't", wont: "won't", didnt: "didn't",
  doesnt: "doesn't", isnt: "isn't", wasnt: "wasn't", arent: "aren't", werent: "weren't",
  havent: "haven't", hasnt: "hasn't", couldnt: "couldn't", shouldnt: "shouldn't",
  wouldnt: "wouldn't", youre: "you're", theyre: "they're", thats: "that's", whats: "what's",
  theres: "there's", heres: "here's", shes: "she's", youve: "you've", theyve: "they've",
  youll: "you'll", theyll: "they'll", itll: "it'll", wouldve: "would've",
  couldve: "could've", shouldve: "should've",
  // classic misspellings
  recieve: "receive", recieved: "received", thier: "their", alot: "a lot", definately: "definitely",
  seperate: "separate", occured: "occurred", untill: "until", wich: "which", whcih: "which",
  wierd: "weird", freind: "friend", beleive: "believe", tommorow: "tomorrow", tomorow: "tomorrow",
  accross: "across", adress: "address", arguement: "argument", begining: "beginning",
  calender: "calendar", commited: "committed", completly: "completely", enviroment: "environment",
  existance: "existence", goverment: "government", happend: "happened", probaly: "probably",
  realy: "really", remeber: "remember", somthing: "something", becuase: "because",
  becasue: "because", beacuse: "because", lenght: "length", widht: "width", heigth: "height",
  fucntion: "function", funtion: "function", retrun: "return", udpate: "update", upate: "update",
  chekc: "check", chcek: "check", statsu: "status", stauts: "status", staus: "status",
  serach: "search", settigns: "settings", setings: "settings", sesion: "session",
};

/** Lowercase words the dictionary lacks but this audience types all the time. */
const TECH_WORDS = [
  "repo", "repos", "npm", "json", "yaml", "localhost", "github", "gitlab", "ui", "ux", "config",
  "configs", "todo", "todos", "lol", "tbh", "imo", "btw", "fyi", "asap", "eta", "pr", "prs",
  "api", "apis", "url", "urls", "env", "dev", "devs", "prod", "auth", "async", "boolean",
  "frontend", "backend", "fullstack", "javascript", "typescript", "nextjs", "readme", "changelog",
  "dropdown", "checkbox", "tooltip", "navbar", "sidebar", "workflow", "workflows", "codebase",
  "webhook", "webhooks", "endpoint", "endpoints", "timestamp", "screenshot", "screenshots",
  "inbox", "chatbot", "subagent", "subagents", "hermes", "agentic", "ok", "okay", "gonna",
  "wanna", "gotta", "kinda", "sorta", "yeah", "yep", "nope", "hmm", "uh", "ah", "oh", "haha",
  "youtube", "tiktok", "gmail", "wifi", "app", "apps", "login", "logout", "signup", "startup",
  "startups", "saas", "llm", "llms", "ai", "gpt", "claude", "vibe", "vibes", "skillset",
  "autocorrect", "autocomplete", "spellcheck", "plugin", "plugins", "dataset", "datasets", "homepage", "username",
  "usernames", "refactor", "refactoring", "dictation", "transcript", "transcripts", "chatgpt", "grammarly",
];

/**
 * Real words that are typos only next to certain words, e.g. "statues check".
 * Checked when the following word is finished.
 */
const PAIR_RULES: { from: string; to: string; next: string[] }[] = [
  { from: "statues", to: "status", next: ["check", "checks", "update", "updates", "report", "reports", "bar", "page", "code", "codes", "quo", "light", "line", "message", "of"] },
  { from: "its", to: "it's", next: ["a", "an", "not", "been", "going", "gonna", "just", "done", "ok", "okay", "fine", "time", "all"] },
  { from: "your", to: "you're", next: ["welcome", "right", "wrong", "going", "gonna", "not", "doing"] },
  { from: "fo", to: "of", next: ["course"] },
  { from: "form", to: "from", next: ["me", "you", "him", "her", "them", "us", "here", "there", "now", "scratch"] },
  { from: "fro", to: "from", next: ["me", "you", "him", "her", "them", "us", "here", "there", "now", "scratch"] },
];

/**
 * Should the earlier word change, given the word now typed after it?
 * `prevWasAutofixedFrom` is the original word when `prev` was itself just
 * autocorrected (so "fo course" → "for course" → "of course").
 */
export function pairFix(prev: string, next: string, prevWasAutofixedFrom?: string): string | null {
  const typed = [prev.toLowerCase(), prevWasAutofixedFrom?.toLowerCase()];
  const n = next.toLowerCase();
  for (const r of PAIR_RULES) {
    if (typed.includes(r.from) && r.next.includes(n)) return matchCase(prev, r.to);
  }
  return null;
}

const ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const ADJ = new Map<string, Set<string>>();
for (let r = 0; r < ROWS.length; r++) {
  for (let c = 0; c < ROWS[r].length; c++) {
    const set = new Set<string>();
    for (let dr = -1; dr <= 1; dr++) {
      const row = ROWS[r + dr];
      if (!row) continue;
      // Rows are staggered: neighbours on the row below sit at c-1..c, above at c..c+1.
      const from = dr === 0 ? c - 1 : dr === 1 ? c - 1 : c;
      const to = dr === 0 ? c + 1 : dr === 1 ? c : c + 1;
      for (let k = from; k <= to; k++) if (row[k] && !(dr === 0 && k === c)) set.add(row[k]);
    }
    ADJ.set(ROWS[r][c], set);
  }
}
const adjacent = (a: string, b: string) => ADJ.get(a)?.has(b) ?? false;

const ALPHA = "abcdefghijklmnopqrstuvwxyz";

type Cand = { word: string; bonus: number };

/** Every dictionary word one edit away, with a bonus for likely slips of the finger. */
function edits1(w: string, known: (s: string) => boolean): Cand[] {
  const out: Cand[] = [];
  const n = w.length;
  for (let i = 0; i < n; i++) {
    // An extra letter was typed.
    const del = w.slice(0, i) + w.slice(i + 1);
    if (known(del)) {
      const dup = w[i] === w[i - 1] || w[i] === w[i + 1];
      const near = adjacent(w[i], w[i - 1] ?? "") || adjacent(w[i], w[i + 1] ?? "");
      out.push({ word: del, bonus: dup ? 1 : near ? 0.6 : 0 });
    }
    // Two letters swapped.
    if (i < n - 1 && w[i] !== w[i + 1]) {
      const tr = w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2);
      if (known(tr)) out.push({ word: tr, bonus: 1.2 });
    }
    // Wrong letter.
    for (const ch of ALPHA) {
      if (ch === w[i]) continue;
      const sub = w.slice(0, i) + ch + w.slice(i + 1);
      if (known(sub)) out.push({ word: sub, bonus: (adjacent(w[i], ch) ? 1 : -0.6) - (i === 0 ? 0.8 : 0) });
    }
  }
  // A letter was left out.
  for (let i = 0; i <= n; i++) {
    for (const ch of ALPHA) {
      const ins = w.slice(0, i) + ch + w.slice(i);
      if (known(ins)) out.push({ word: ins, bonus: (ch === w[i - 1] || ch === w[i] ? 1 : 0.2) - (i === 0 ? 0.8 : 0) });
    }
  }
  return out;
}

function best(cands: Cand[], dict: Dict): { word: string; score: number; rank: number }[] {
  const by = new Map<string, { word: string; score: number; rank: number }>();
  for (const c of cands) {
    const rank = dict.rank.get(c.word) ?? 999999;
    let score = -Math.log(rank + 50) + c.bonus;
    if (rank > 40000) score -= 1.5;
    const prev = by.get(c.word);
    if (!prev || prev.score < score) by.set(c.word, { word: c.word, score, rank });
  }
  return [...by.values()].sort((a, b) => b.score - a.score);
}

export function matchCase(original: string, fix: string): string {
  if (fix === "I" || fix.startsWith("I'")) return fix;
  if (original[0] && original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()) {
    return fix[0].toUpperCase() + fix.slice(1);
  }
  return fix;
}

/** A word worth checking: letters (and inner apostrophes) only. */
export const WORD_RE = /^[A-Za-z]+(?:'[A-Za-z]+)?$/;

/** Is this already a word we know? */
export function isKnown(word: string, dict: Dict, ctx: Pick<CheckContext, "learned" | "agentName">): boolean {
  const w = word.toLowerCase();
  return dict.rank.has(w) || ctx.learned.has(w) || (!!ctx.agentName && w === ctx.agentName.toLowerCase());
}

export function check(word: string, dict: Dict, ctx: CheckContext): Verdict {
  if (!WORD_RE.test(word)) return null;
  const lower = word.toLowerCase();
  if (ctx.learned.has(lower)) return null;

  // Acronyms, CamelCase and names stay as typed.
  if (word.length > 1 && word === word.toUpperCase()) return null;
  if (/[A-Z]/.test(word.slice(1))) return null;
  const capital = word[0] !== lower[0];
  if (capital && !ctx.sentenceStart) return null;

  const mapped = TYPO_MAP[lower];
  if (mapped) return { kind: "fix", to: matchCase(word, mapped) };

  const agent = ctx.agentName?.trim();
  if (agent && /^[A-Za-z]+$/.test(agent)) {
    const a = agent.toLowerCase();
    if (lower === a) return null;
    if (lower.length >= 4 && distance(lower, a) === 1) return { kind: "fix", to: agent };
  }

  if (dict.rank.has(lower) || lower.includes("'")) return null;
  // Short unknown words are usually abbreviations or jargon: leave them.
  if (lower.length < 4) return null;

  const known = (s: string) => dict.rank.has(s);
  let ranked = best(edits1(lower, known), dict);
  let dist = 1;
  if (!ranked.length && lower.length >= 6) {
    const two: Cand[] = [];
    for (const c of edits1Raw(lower)) for (const d of edits1(c, known)) two.push({ word: d.word, bonus: d.bonus - 1 });
    ranked = best(two, dict);
    dist = 2;
  }
  if (!ranked.length) return null;
  const [top, second] = ranked;
  const margin = second ? top.score - second.score : 9;
  const to = matchCase(word, top.word);
  if (dist === 1 && top.rank <= 40000 && margin >= 1.2) return { kind: "fix", to };
  if (dist === 2 && lower.length >= 7 && top.rank <= 20000 && margin >= 2) return { kind: "fix", to };
  if (top.rank <= 60000) return { kind: "suggest", to };
  return null;
}

/**
 * Up to `n` likely spellings for a word the dictionary doesn't know, best
 * first, in the word's own case. Used by the underline card, which shows
 * options rather than fixing on its own.
 */
export function suggestFor(word: string, dict: Dict, n = 3, agentName?: string): string[] {
  const lower = word.toLowerCase();
  const out: string[] = [];
  const mapped = TYPO_MAP[lower];
  if (mapped) out.push(matchCase(word, mapped));
  const agent = agentName?.trim();
  if (agent && /^[A-Za-z]+$/.test(agent) && lower.length >= 4 && distance(lower, agent.toLowerCase()) <= 1) out.push(agent);
  if (WORD_RE.test(word) && !lower.includes("'")) {
    const known = (s: string) => dict.rank.has(s);
    let ranked = best(edits1(lower, known), dict);
    if (ranked.length < n && lower.length >= 5) {
      const two: Cand[] = [];
      for (const c of edits1Raw(lower)) for (const d of edits1(c, known)) two.push({ word: d.word, bonus: d.bonus - 1 });
      const more = best(two, dict).filter((r) => r.rank <= 30000);
      ranked = [...ranked, ...more.filter((m) => !ranked.some((r) => r.word === m.word))];
    }
    for (const r of ranked) if (r.rank <= 60000) out.push(matchCase(word, r.word));
  }
  return [...new Set(out)].filter((s) => s.toLowerCase() !== lower).slice(0, n);
}

/** All strings one edit away (no dictionary filter), for the two-edit search. */
function edits1Raw(w: string): string[] {
  const out = new Set<string>();
  const n = w.length;
  for (let i = 0; i < n; i++) {
    out.add(w.slice(0, i) + w.slice(i + 1));
    if (i < n - 1) out.add(w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2));
    for (const ch of ALPHA) out.add(w.slice(0, i) + ch + w.slice(i + 1));
  }
  for (let i = 0; i <= n; i++) for (const ch of ALPHA) out.add(w.slice(0, i) + ch + w.slice(i));
  return [...out];
}

/** Optimal string alignment distance (Levenshtein plus swaps). */
export function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// ---- text context -----------------------------------------------------------

/** First words that mark a line as a shell command, left alone. */
const COMMANDS = new Set([
  "git", "npm", "npx", "pnpm", "yarn", "node", "cd", "ls", "python", "python3", "pip", "pip3",
  "curl", "wget", "ssh", "sudo", "docker", "kubectl", "brew", "winget", "choco", "mkdir",
  "powershell", "pwsh", "bash", "gh",
]);

/**
 * Is position `pos` inside code: a ``` block, an `inline span`, a shell-command
 * line, or a slash command?
 */
export function inCode(text: string, pos: number): boolean {
  const before = text.slice(0, pos);
  const fences = before.split("```").length - 1;
  if (fences % 2 === 1) return true;
  const lastFence = before.lastIndexOf("```");
  const afterFence = lastFence < 0 ? before : before.slice(lastFence + 3);
  const ticks = (afterFence.match(/`/g) ?? []).length;
  if (ticks % 2 === 1) return true;
  const line = before.slice(before.lastIndexOf("\n") + 1);
  if (/^\s*[/$]/.test(line) || /^( {4}|\t)/.test(line)) return true;
  // "git status" is a command; "Git is down" (capitalised) is a sentence.
  const first = line.trimStart().split(/\s+/)[0];
  return !!first && COMMANDS.has(first) && line.trimStart().length > first.length;
}

/** Does the word starting at `start` begin a sentence? */
export function startsSentence(text: string, start: number): boolean {
  const before = text.slice(0, start).replace(/[ \t"'(\[]+$/, "");
  return before === "" || /[.!?\n]$/.test(before);
}

export type Token = { start: number; end: number; word: string };

/**
 * The word just before `pos` (where `pos` is right after a typed space).
 * Returns null when the chunk is not a plain word: URLs, paths, emails,
 * hashtags, numbers and the like are left alone.
 */
export function wordBefore(text: string, pos: number): Token | null {
  let i = pos;
  while (i > 0 && /\s/.test(text[i - 1])) i--;
  const chunkEnd = i;
  let s = chunkEnd;
  while (s > 0 && !/\s/.test(text[s - 1])) s--;
  const chunk = text.slice(s, chunkEnd);
  const m = chunk.match(/^([("'\[]*)(.*?)([.,!?;:)"'\]]*)$/);
  if (!m) return null;
  const word = m[2];
  if (!WORD_RE.test(word)) return null;
  const start = s + m[1].length;
  return { start, end: start + word.length, word };
}
