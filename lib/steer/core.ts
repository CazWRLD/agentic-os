/**
 * Steer: a scrubbable, steerable story stream (pure logic, shared by the page and /api/steer).
 *
 * Adapted from Chuanqi Sun's "Spaceship IDE" (https://github.com/chuanqisun/spaceship, MIT licence):
 * the dimension catalog, the KEY PHRASES / CONTROLS / STORY SO FAR prompt grammar, graded control
 * words and the echo trim follow that project. Everything here is framework-free so
 * scripts/test_steer.mjs can run it under plain Node.
 */

/** A shaded run of words around a keyword: `keyword` is a word index into wordsOf(text). */
export type Box = { keyword: number; before: number; after: number };
/** A box as the text it covers. */
export type Lead = { before: string; keyword: string; after: string };

/** One way the next passage can vary: a two-pole scale, or a choice among options. */
export type Dimension = { name: string } & ({ kind: "scale"; low: string; high: string } | { kind: "choice"; options: string[] });
/** A dimension plus where it is set (0..1 across the poles/options) and how hard it pushes (0..1). */
export type Control = { dimension: Dimension; position: number; strength: number };
export type StrengthLevel = "slight" | "moderate" | "strong";

export const MAX_LEADS = 6;
export const MAX_CONTROLS = 6;
export const STORY_MAX_WORDS = 400;
const MAX_ECHO_WORDS = 6;
const MAX_LABEL_WORDS = 3;

// ---------------------------------------------------------------------------- words & sentences

export type Word = { text: string; start: number; end: number };

/** Whitespace-separated words with their character offsets. */
export function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  for (const m of text.matchAll(/\S+/g)) out.push({ text: m[0], start: m.index!, end: m.index! + m[0].length });
  return out;
}

export const countWords = (text: string) => (text.match(/\S+/g) ?? []).length;

/** The text up to and including its `count`-th word (no trailing space). */
export function firstWords(text: string, count: number): string {
  if (count <= 0) return "";
  const words = wordsOf(text);
  if (count >= words.length) return text.trimEnd();
  return text.slice(0, words[count - 1].end);
}

/** A word ends a sentence when it ends in . ! ? (optionally followed by quotes or brackets). */
export const endsSentence = (word: string) => /[.!?…]["'”’)\]]*$/.test(word);

/** Sentences as [first, last] word index ranges (the last one may be unfinished). */
export function sentencesOf(words: Pick<Word, "text">[]): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  words.forEach((w, i) => {
    if (endsSentence(w.text)) {
      out.push([start, i]);
      start = i + 1;
    }
  });
  if (start < words.length) out.push([start, words.length - 1]);
  return out;
}

const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "").replaceAll("’", "'");

// ---------------------------------------------------------------------------- boxes

export function leadOf(words: Pick<Word, "text">[], box: Box): Lead | null {
  const first = box.keyword - box.before;
  const last = box.keyword + box.after;
  if (first < 0 || last >= words.length || box.before < 0 || box.after < 0) return null;
  const join = (a: number, b: number) => words.slice(a, b).map((w) => w.text).join(" ");
  return {
    before: box.before ? join(first, box.keyword) + " " : "",
    keyword: words[box.keyword].text,
    after: box.after ? " " + join(box.keyword + 1, last + 1) : "",
  };
}

/** A box from a selected word range: the longest word is the keyword. */
export function boxFromRange(words: Pick<Word, "text">[], from: number, to: number): Box | null {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(words.length - 1, Math.max(from, to));
  if (b < a || !words.length) return null;
  let keyword = a;
  for (let i = a; i <= b; i++) if (bare(words[i].text).length > bare(words[keyword].text).length) keyword = i;
  return { keyword, before: keyword - a, after: b - keyword };
}

/**
 * Maps one model line ("lone [figure] hunched over") back onto the text: the last exact occurrence of the
 * phrase, else the last occurrence of the bracketed keyword alone. Returns null when neither is found.
 */
export function boxFromLine(line: string, words: Pick<Word, "text">[]): Box | null {
  const clean = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim();
  const open = clean.indexOf("[");
  const close = clean.indexOf("]", open);
  const has = open !== -1 && close !== -1;
  const phrase = (clean.replace(/[[\]]/g, "").match(/\S+/g) ?? []).map(bare).filter(Boolean);
  if (!phrase.length) return null;
  const offset = has ? (clean.slice(0, open).match(/\S+/g) ?? []).map(bare).filter(Boolean).length : phrase.length - 1;
  const textWords = words.map((w) => bare(w.text));
  for (let at = textWords.length - phrase.length; at >= 0; at--) {
    if (phrase.every((w, i) => textWords[at + i] === w) && offset < phrase.length)
      return { keyword: at + offset, before: offset, after: phrase.length - 1 - offset };
  }
  const keyword = has ? bare((clean.slice(open + 1, close).match(/\S+/) ?? [""])[0]) : "";
  const at = keyword ? textWords.lastIndexOf(keyword) : -1;
  return at === -1 ? null : { keyword: at, before: 0, after: 0 };
}

export function sameBox(a: Box, b: Box) {
  return a.keyword === b.keyword && a.before === b.before && a.after === b.after;
}

// ---------------------------------------------------------------------------- dimensions

/** Story axes, most consequential first. `focus` has no generic options: the model fills in the characters. */
export const CATALOG: Dimension[] = [
  { name: "tension", kind: "scale", low: "relaxed", high: "strained" },
  { name: "resolution", kind: "scale", low: "open question", high: "answered" },
  { name: "pace", kind: "scale", low: "compressed", high: "expanded" },
  { name: "mode", kind: "choice", options: ["dialogue", "action", "description"] },
  { name: "focus", kind: "choice", options: [] },
  { name: "tone", kind: "choice", options: ["wry", "tender", "somber", "wondrous"] },
  { name: "distance", kind: "scale", low: "outside view", high: "inside mind" },
  { name: "fortune", kind: "scale", low: "worsens", high: "improves" },
  { name: "surprise", kind: "scale", low: "expected", high: "unexpected" },
];
const CHARACTERS = "<characters>";
export const MENU_SIZE = 5;

export function axisLine(d: Dimension) {
  if (d.kind === "scale") return `${d.name}: ${d.low} | ${d.high}`;
  return `${d.name}: ${d.options.length ? d.options.join(" | ") : `${CHARACTERS} | narrator`}`;
}

/** Reads "name: label | label" as one of `axes` (keeping its kind); null when it isn't one or doesn't fit. */
export function dimensionFromLine(line: string, axes: Dimension[]): Dimension | null {
  const i = line.indexOf(":");
  if (i === -1) return null;
  const name = line.slice(0, i).replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim().toLowerCase();
  const axis = axes.find((a) => a.name === name);
  const labels = line.slice(i + 1).split("|").map((l) => l.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim());
  if (!axis || !labels.every((l) => l && l !== CHARACTERS && l.split(" ").length <= MAX_LABEL_WORDS)) return null;
  if (axis.kind === "scale") return labels.length === 2 ? { name: axis.name, kind: "scale", low: labels[0], high: labels[1] } : null;
  return labels.length >= 2 && labels.length <= 4 ? { name: axis.name, kind: "choice", options: labels } : null;
}

/** The free catalog axes for a menu (those not already taken). */
export function freeAxes(taken: string[]) {
  const t = taken.map((n) => n.toLowerCase());
  return CATALOG.filter((d) => !t.includes(d.name));
}

/** Fills a short or garbled model menu from the catalog's generic axes. */
export function completeMenu(picked: Dimension[], free: Dimension[], size = MENU_SIZE): Dimension[] {
  const generic = free.filter((d) => d.kind === "scale" || d.options.length);
  const out = [...picked];
  for (const d of generic) {
    if (out.length >= size) break;
    if (!out.some((p) => p.name === d.name)) out.push(d);
  }
  return out.slice(0, size);
}

export function optionIndexAt(count: number, position: number) {
  return Math.max(0, Math.min(count - 1, Math.floor(position * count)));
}

export function gradeIndexOf(position: number) {
  if (position < 0.2) return 0;
  if (position < 0.4) return 1;
  if (position <= 0.6) return 2;
  if (position <= 0.8) return 3;
  return 4;
}

/** "very calm", "somewhat tense", "midway between calm and tense", or the chosen option. */
export function valueOf({ dimension: d, position }: Pick<Control, "dimension" | "position">) {
  if (d.kind === "choice") return d.options[optionIndexAt(d.options.length, position)] ?? "";
  return ["very " + d.low, "somewhat " + d.low, `midway between ${d.low} and ${d.high}`, "somewhat " + d.high, "very " + d.high][gradeIndexOf(position)];
}

export function strengthLevelOf(strength: number): StrengthLevel {
  if (strength < 1 / 3) return "slight";
  if (strength < 2 / 3) return "moderate";
  return "strong";
}

export function controlLine(c: Control) {
  const options = c.dimension.kind === "choice" ? ` (options: ${c.dimension.options.join(", ")})` : "";
  return `${c.dimension.name}: ${valueOf(c)}${options} (${strengthLevelOf(c.strength)})`;
}

/** Position that selects option `i` of a choice (the middle of its sector). */
export const positionOfOption = (count: number, i: number) => (i + 0.5) / Math.max(1, count);

// ---------------------------------------------------------------------------- prompts

export const STORY_SYSTEM = `Continue the story. The user message is its opening, which may stop mid-sentence.

- Output only the words that come next. Do not repeat the opening.
- Your first word directly follows the opening's last word.
- Plain text only. No title, markdown or commentary.
- At most ${STORY_MAX_WORDS} words. End on a complete sentence.`;

export const STEERED_SYSTEM = `Continue the story. The user message may list KEY PHRASES and CONTROLS, then the story so far, which may stop mid-sentence.

- Output only the words that come next. Your first word directly follows the story's last word: if the story stops mid-sentence, finish that sentence first. Never repeat or restart any of the story so far, not even its last word.
- Key phrases lead what happens next: build the continuation on them, most of all on the [bracketed] words.
- Controls set how the next passage reads. Each is a dimension given by its name and its poles or options; infer from the labels what to change in the events, focus or style. A scale gives a position between two poles: at an extreme, exaggerate that pole so a reader notices it within two sentences; midway, balance both. A choice names the option to follow. Each control ends with a strength in parentheses. Strong: it dominates every sentence. Moderate: a clear influence throughout. Slight: one or two touches only, never the overall character of the passage. Exaggerate a pole only at strong. Obey every control from the first sentence to the last, but never write a label itself as words of the story.
- With both, key phrases are the content and controls are the manner.
- Plain text only. No title, markdown or commentary.
- Write 120 to 300 words, never more than ${STORY_MAX_WORDS}. End on a complete sentence.`;

/** Keeps prompts small: only the last `maxChars` of a long story go to the model (cut at a word). */
export function tailOf(text: string, maxChars = 12000) {
  if (text.length <= maxChars) return text;
  const cut = text.slice(text.length - maxChars);
  return "…" + cut.slice(cut.search(/\s/) + 1);
}

export function steeredUserMessage(prefix: string, leads: Lead[], controls: Control[]) {
  const blocks: [string, string[]][] = [
    ["KEY PHRASES", leads.map((l) => `${l.before}[${l.keyword}]${l.after}`)],
    ["CONTROLS", controls.map(controlLine)],
    ["STORY SO FAR", [tailOf(prefix)]],
  ];
  return blocks.filter(([, lines]) => lines.length).map(([h, lines]) => `${h}\n${lines.join("\n")}`).join("\n\n");
}

/** System + user messages for one continuation. */
export function continuationRequest(prefix: string, leads: Lead[], controls: Control[]) {
  const steered = leads.length > 0 || controls.length > 0;
  return steered
    ? { system: STEERED_SYSTEM, user: steeredUserMessage(prefix, leads, controls) }
    : { system: STORY_SYSTEM, user: tailOf(prefix) };
}

export const ATTENTION_SYSTEM = `The user message is the start of a story, cut off where the reader is. Pick the key phrases already in it that the very next words depend on most.

- Pick 1 to 3 phrases: 1 when a single phrase drives what comes next, more only when several do.
- Each phrase is an exact, unbroken copy of 2 to 8 consecutive words from the story. Do not skip, change, add or predict words.
- In every phrase, wrap the single word that matters most in [brackets].
- Output one phrase per line and nothing else.`;

export const DIMENSION_SYSTEM = `The user message has the start of a story, cut off where the reader is, sometimes key phrases (keyword in brackets), and a list of axes. Each axis is one way the next 100 words could vary, written as "name: label | label".

Pick the axes that matter most for what could happen next, as many as asked, most important first. With key phrases, favor the axes that act on them. Output the picked lines unchanged, one per line, and nothing else.

The one exception is focus, who the passage follows: replace <characters> with each character present in the story, by name or in at most 3 words. Include focus whenever the story names a character; leave it out when the story has no character yet.`;

export function dimensionUserMessage(text: string, leads: Lead[], free: Dimension[], size: number) {
  const keys = leads.length ? `Key phrases:\n${leads.map((l) => `- ${l.before}[${l.keyword}]${l.after}`).join("\n")}\n` : "";
  return `Story: ${tailOf(text, 6000)}\n${keys}Axes:\n${free.map(axisLine).join("\n")}\nPick ${size}.`;
}

export const REALIZE_SYSTEM = `You check whether new story sentences deliver what writing controls ask for.
The user message has the story so far, numbered CANDIDATE SENTENCES, and numbered CONTROLS.
For each control, find the single candidate sentence that most clearly shows the control's value, and how sure you are (0 to 1) that it does.
Reply with ONE line of JSON and nothing else: {"results":[{"control":1,"sentence":3,"confidence":0.9}]}
Use "sentence":0 when no candidate shows it.`;

export function realizeUserMessage(context: string, sentences: string[], controls: Control[]) {
  return [
    context ? `STORY SO FAR\n${tailOf(context, 4000)}` : "",
    `CANDIDATE SENTENCES\n${sentences.map((s, i) => `[${i + 1}] ${s}`).join("\n")}`,
    `CONTROLS\n${controls.map((c, i) => `[${i + 1}] ${c.dimension.name}: ${valueOf(c)}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
}

export type Realization = { control: number; sentence: number; confidence: number };

/** Parses the realize reply (tolerates code fences and stray text); keeps in-range entries only. */
export function parseRealizations(reply: string, sentenceCount: number, controlCount: number): Realization[] {
  const m = reply.match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const results = (JSON.parse(m[0]) as { results?: unknown }).results;
    if (!Array.isArray(results)) return [];
    return results
      .map((r) => r as Record<string, unknown>)
      .map((r) => ({ control: Number(r.control) - 1, sentence: Number(r.sentence) - 1, confidence: Math.max(0, Math.min(1, Number(r.confidence))) }))
      .filter((r) => Number.isInteger(r.control) && r.control >= 0 && r.control < controlCount && Number.isInteger(r.sentence) && r.sentence >= 0 && r.sentence < sentenceCount && Number.isFinite(r.confidence));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------- streaming helpers

/** Drops leading words of `head` that repeat the last words of `prefix` (models sometimes echo before continuing). */
export function withoutEcho(prefix: string, head: string) {
  const start = head.trimStart();
  const tail = (prefix.match(/\S+/g) ?? []).slice(-MAX_ECHO_WORDS).map(bare);
  const words = [...start.matchAll(/\S+/g)];
  for (let n = Math.min(tail.length, words.length); n > 0; n--) {
    if (tail.slice(-n).every((w, i) => w !== "" && w === bare(words[i][0]))) return start.slice(words[n - 1].index! + words[n - 1][0].length).trimStart();
  }
  return start;
}

/**
 * Wraps a stream of model deltas: holds the first few words to trim an echo of the prefix, then joins the
 * continuation to the prefix with exactly one space (none when the prefix is empty or already ends in space).
 */
export async function* trimmedContinuation(prefix: string, deltas: AsyncIterable<string>): AsyncGenerator<string> {
  let head: string | undefined = "";
  const join = (s: string) => (!prefix || /\s$/.test(prefix) || /^[,.;:!?…'’)]/.test(s) ? s : " " + s);
  for await (const delta of deltas) {
    if (head === undefined) {
      yield delta;
      continue;
    }
    head += delta;
    if (countWords(head) <= MAX_ECHO_WORDS) continue;
    const rest = withoutEcho(prefix, head);
    head = undefined;
    if (rest) yield join(rest);
  }
  if (head) {
    const rest = withoutEcho(prefix, head);
    if (rest) yield join(rest);
  }
}

/** Splits an async stream of chunks into lines. */
export async function* linesOf(deltas: AsyncIterable<string>) {
  let buf = "";
  for await (const d of deltas) {
    const lines = (buf + d).split("\n");
    buf = lines.pop()!;
    yield* lines;
  }
  if (buf) yield buf;
}

// ---------------------------------------------------------------------------- offline simulation

const LOREM =
  "the lamp hummed low over the map while rain kept time on the glass and somewhere below a door answered the wind with a slow patient knock that nobody went to open".split(" ");

/** Deterministic-enough offline text so the page works with no key and no network. */
export function simulatedWords(leads: Lead[], controls: Control[], count: number, rand: () => number = Math.random): string {
  const steered = [...leads.map((l) => l.keyword), ...controls.map((c) => valueOf(c).split(" ").pop() ?? "")].filter(Boolean);
  const out: string[] = [];
  let capital = true;
  for (let i = 0; i < count; i++) {
    let w = steered.length && rand() < 0.2 ? steered[Math.floor(rand() * steered.length)] : LOREM[Math.floor(rand() * LOREM.length)];
    w = w.replace(/[.,!?]+$/, "");
    if (capital) w = w[0].toUpperCase() + w.slice(1);
    capital = rand() < 1 / 14 || i === count - 1;
    out.push(capital ? w + "." : w);
  }
  return out.join(" ");
}
