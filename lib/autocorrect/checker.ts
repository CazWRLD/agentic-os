/**
 * Writing check for a whole message: spelling, grammar and clarity issues,
 * each with a fix and a one-line reason. Pure functions, no DOM, so the Chat
 * composer can run it on every change (it takes well under a millisecond per
 * sentence) and tests can run it in Node.
 *
 * Spelling uses the autocorrect word list (engine.ts). Grammar and clarity are
 * small, conservative rules: each one only fires on patterns that are wrong
 * (or wordy) nearly every time, and each can be ignored or turned off.
 */

import { inCode, isKnown, matchCase, startsSentence, suggestFor, TYPO_MAP, WORD_RE, type Dict } from "./engine";

export type IssueKind = "spelling" | "grammar" | "clarity";

export type Issue = {
  /** Stable across re-checks while the text around it doesn't change. */
  id: string;
  start: number;
  end: number;
  kind: IssueKind;
  /** The text the range holds. */
  text: string;
  /** Replacements, best first. "" deletes the range. Empty when there's no sure fix (spelling only). */
  fixes: string[];
  /** One line on why. */
  reason: string;
  /** Which check found it (for Ignore and "turn this check off"). */
  rule: string;
};

export type CheckOptions = {
  learned: Set<string>;
  /** Keys from issueKey() that were dismissed. */
  ignored?: Set<string>;
  /** Rules turned off. */
  offRules?: Set<string>;
  agentName?: string;
  /** Where the caret is: the word being typed there isn't checked for spelling yet. */
  caret?: number;
};

export const RULE_LABEL: Record<string, string> = {
  spelling: "Spelling",
  apostrophe: "Missing apostrophe",
  "cap-i": "Capital I",
  repeat: "Repeated word",
  "a-an": "A or an",
  capital: "Sentence capitals",
  "space-before": "Space before punctuation",
  "space-after": "Space after a comma",
  "double-space": "Extra spaces",
  "of-have": "Could of / could have",
  "then-than": "Then / than",
  "to-too": "To / too",
  "your-youre": "Your / you're",
  "its-its": "Its / it's",
  "lets": "Lets / let's",
  wordy: "Wordy phrases",
  filler: "Filler words",
};

export function issueKey(i: Pick<Issue, "rule" | "text">): string {
  return `${i.rule}:${i.text.toLowerCase()}`;
}

/** Longest message checked; past this only the start is underlined. */
const MAX_CHECK = 12000;

type Draft = Omit<Issue, "id">;

/** Every issue in `text`, in order, none overlapping. */
export function findIssues(text: string, dict: Dict, opts: CheckOptions): Issue[] {
  const t = text.length > MAX_CHECK ? text.slice(0, MAX_CHECK) : text;
  const codeAt = codeMap(t);
  const out: Draft[] = [];
  const off = opts.offRules ?? new Set<string>();
  const push = (d: Draft) => {
    if (off.has(d.rule)) return;
    if (codeAt(d.start) || codeAt(Math.max(d.start, d.end - 1))) return;
    if (opts.ignored?.has(issueKey(d))) return;
    out.push(d);
  };
  spelling(t, dict, opts, push);
  grammar(t, push);
  // Earlier issues win; at the same spot, a sure fix beats a guess.
  out.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Issue[] = [];
  let reach = -1;
  for (const d of out) {
    if (d.start < reach) continue;
    kept.push({ ...d, id: `${d.rule}@${d.start}:${d.text}` });
    reach = d.end;
  }
  return kept;
}

/** Apply fixes (each issue's first fix) to `text`, last first so offsets hold. */
export function applyFixes(text: string, issues: Issue[]): string {
  let s = text;
  for (const i of [...issues].sort((a, b) => b.start - a.start)) {
    if (!i.fixes.length || s.slice(i.start, i.end) !== i.text) continue;
    s = s.slice(0, i.start) + i.fixes[0] + s.slice(i.end);
  }
  return s;
}

// ---- code, links and paths are left alone ------------------------------------

/** A lookup: is this offset inside code, a link, a path or an email? */
function codeMap(text: string): (pos: number) => boolean {
  const spans: [number, number][] = [];
  const re = /(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+|(?:[A-Za-z]:)?[\\/][\w.\\/-]+|\S+\.(?:com|org|net|io|dev|app|ts|tsx|js|py|md|json|txt)\b\S*/g;
  for (let m; (m = re.exec(text));) spans.push([m.index, m.index + m[0].length]);
  return (pos: number) => spans.some(([a, b]) => pos >= a && pos < b) || inCode(text, pos);
}

// ---- spelling ----------------------------------------------------------------

function spelling(text: string, dict: Dict, opts: CheckOptions, push: (d: Draft) => void) {
  const chunk = /\S+/g;
  for (let m; (m = chunk.exec(text));) {
    const raw = m[0];
    const parts = raw.match(/^([(\"'\[]*)(.*?)([.,!?;:)\"'\]]*)$/);
    if (!parts) continue;
    const word = parts[2];
    if (!WORD_RE.test(word)) continue;
    const start = m.index + parts[1].length;
    const end = start + word.length;
    // The word being typed right now: wait until it's finished.
    if (opts.caret !== undefined && opts.caret === end) continue;
    const lower = word.toLowerCase();
    if (opts.learned.has(lower)) continue;
    const mapped = TYPO_MAP[lower];
    if (mapped) {
      if (word === "I") continue;
      const fix = matchCase(word, mapped);
      if (fix === word) continue;
      const rule = lower === "i" ? "cap-i" : mapped.includes("'") && !lower.includes("'") && mapped.replace("'", "") === lower ? "apostrophe" : "spelling";
      push({
        start, end, kind: rule === "spelling" ? "spelling" : "grammar", text: word, fixes: [fix], rule,
        reason: rule === "cap-i" ? "“I” is always a capital." : rule === "apostrophe" ? "This needs an apostrophe." : "Looks like a typo.",
      });
      continue;
    }
    // Acronyms, CamelCase and names (a capital mid-sentence) stay as typed.
    if (word.length > 1 && word === word.toUpperCase()) continue;
    if (/[A-Z]/.test(word.slice(1))) continue;
    if (word[0] !== lower[0] && !startsSentence(text, start)) continue;
    if (lower.includes("'")) continue;
    if (isKnown(word, dict, { learned: opts.learned, agentName: opts.agentName })) continue;
    if (lower.length < 3) continue;
    const fixes = suggestFor(word, dict, 3, opts.agentName);
    push({
      start, end, kind: "spelling", text: word, fixes, rule: "spelling",
      reason: fixes.length ? "Not in the dictionary. Did you mean this?" : "Not in the dictionary. Add it if it's right.",
    });
  }
}

// ---- grammar and clarity -----------------------------------------------------

/** Words after "a" that start with a vowel letter but a consonant sound, and the reverse. */
const CONSONANT_SOUND = /^(uni(?!nt|mp|nd|nf|ns|nh|nv)|use|usu|usa|uti|ure|uro|eu|ewe|one|once|ufo|ubiq|uk\b|ukr)/i;
const VOWEL_SOUND = /^(hour|honest|honor|honour|heir)/i;
/** Letters whose name starts with a vowel sound, for acronyms ("an FBI agent", "a URL"). */
const VOWEL_LETTERS = new Set("AEFHILMNORSX".split(""));

function wantsAn(word: string): boolean | null {
  const w = word.replace(/^["'(]/, "");
  if (!/^[A-Za-z]/.test(w)) return /^(8|11|18|80)/.test(w) ? true : /^\d/.test(w) ? false : null;
  if (w.length > 1 && w.length <= 5 && w === w.toUpperCase() && /^[A-Z]+$/.test(w)) return VOWEL_LETTERS.has(w[0]);
  if (VOWEL_SOUND.test(w)) return true;
  if (CONSONANT_SOUND.test(w)) return false;
  return /^[aeiou]/i.test(w);
}

const REPEAT_OK = new Set(["had", "that", "is", "bye", "ha", "haha", "no", "very", "so", "really", "go", "yeah", "knock", "tsk", "blah", "far", "more", "on", "and"]);
const ABBREV_BEFORE = /\b(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|st|no|approx|incl)\.$/i;

const WORDY: [RegExp, string, string][] = [
  [/\bin order to\b/gi, "to", "Shorter says the same."],
  [/\bdue to the fact that\b/gi, "because", "Shorter says the same."],
  [/\bat this point in time\b/gi, "now", "Shorter says the same."],
  [/\bin the event that\b/gi, "if", "Shorter says the same."],
  [/\bfor the purpose of\b/gi, "for", "Shorter says the same."],
  [/\ba large number of\b/gi, "many", "Shorter says the same."],
  [/\beach and every\b/gi, "every", "Shorter says the same."],
  [/\bthe reason why is because\b/gi, "because", "Shorter says the same."],
  [/\bvery unique\b/gi, "unique", "Unique can't be more or less."],
  [/\bin spite of the fact that\b/gi, "although", "Shorter says the same."],
];

const COMPARATIVE = "more|less|better|worse|rather|other|bigger|smaller|faster|slower|longer|shorter|higher|lower|greater|fewer|easier|harder|cheaper|larger|older|younger|newer|earlier|later|sooner";
const TOO_NEXT = "much|many|late|early|big|small|long|short|fast|slow|hard|soon|far|high|low|loud|quiet|expensive|cheap|busy|tired|good|bad";
const LETS_NEXT = "go|do|see|try|get|make|talk|work|start|build|keep|move|take|look|have|just|be|find|figure|fix|add|run|check|put|test|ship|begin|focus|play|pick|plan|think|switch|use|write|open|say|hear|call|wait|finish|clean|set|change|break|walk|get";

function grammar(text: string, push: (d: Draft) => void) {
  const each = (re: RegExp, fn: (m: RegExpExecArray) => void) => { for (let m; (m = re.exec(text));) fn(m); };

  // Repeated word: "the the".
  each(/\b([A-Za-z']+)(\s+)\1\b/gi, (m) => {
    if (REPEAT_OK.has(m[1].toLowerCase())) return;
    push({ start: m.index, end: m.index + m[0].length, kind: "grammar", text: m[0], fixes: [m[1]], rule: "repeat", reason: "The same word twice in a row." });
  });

  // A / an.
  each(/\b(a|an|A|An)(\s+)([A-Za-z0-9][\w'-]*)/g, (m) => {
    const an = wantsAn(m[3]);
    if (an === null) return;
    const isAn = m[1].toLowerCase() === "an";
    if (an === isAn) return;
    // "a" as a list letter or a grade ("plan a or b", "got an A") is left alone.
    if (/^[A-Za-z]$/.test(m[3]) || /\b(?:plan|option|part|grade|type|vitamin)\s+$/i.test(text.slice(Math.max(0, m.index - 12), m.index))) return;
    const fix = an ? (m[1][0] === "A" ? "An" : "an") : (m[1][0] === "A" ? "A" : "a");
    push({
      start: m.index, end: m.index + m[1].length, kind: "grammar", text: m[1], fixes: [fix], rule: "a-an",
      reason: an ? `Use “an” before a vowel sound (“${m[3]}”).` : `Use “a” before a consonant sound (“${m[3]}”).`,
    });
  });

  // Sentence starts with a capital. A message typed all in lowercase is a style, not a slip: left alone.
  if (/[A-Z]/.test(text)) each(/(^|[.!?]["')\]]?\s+|\n\s*)([a-z][a-z']*)/g, (m) => {
    const start = m.index + m[1].length;
    const word = m[2];
    if (m[1] && /[.]/.test(m[1])) {
      const before = text.slice(0, m.index + 1);
      if (ABBREV_BEFORE.test(before) || /\d\.$/.test(before) || /\.\.$/.test(before)) return;
    }
    // A line that starts with a lowercase command or list marker reads as code or notes.
    if (/^\n/.test(m[1]) && /^\s*[-*•]/.test(text.slice(m.index + 1))) return;
    if (word === "i" || /^(e\.g|i\.e|etc)/.test(text.slice(start, start + 4))) return;
    // Only the first letter is a capital candidate: "iPhone"-like words are left alone.
    const end = start + word.length;
    if (text[end] === "." && /^[a-z]\.[a-z]/i.test(text.slice(start, end + 3))) return;
    push({ start, end, kind: "grammar", text: word, fixes: [word[0].toUpperCase() + word.slice(1)], rule: "capital", reason: "Start a sentence with a capital letter." });
  });

  // Space before punctuation: "done ," → "done,". Smileys like ":)" and ellipses stay.
  each(/([A-Za-z0-9)])( +)([,.!?;:])(?=\s|$)/g, (m) => {
    if (m[3] === ":" ) return;
    const start = m.index + m[1].length;
    push({ start, end: start + m[2].length + 1, kind: "grammar", text: m[2] + m[3], fixes: [m[3]], rule: "space-before", reason: "No space before punctuation." });
  });

  // Missing space after a comma or semicolon between words ("yes,please"). Numbers like 1,000 stay.
  each(/([A-Za-z])([,;])([A-Za-z])/g, (m) => {
    const start = m.index + 1;
    push({ start, end: start + 1, kind: "grammar", text: m[2], fixes: [`${m[2]} `], rule: "space-after", reason: `Add a space after the ${m[2] === "," ? "comma" : "semicolon"}.` });
  });

  // Two or more spaces between words.
  each(/(\S)( {2,})(?=\S)/g, (m) => {
    const start = m.index + 1;
    push({ start, end: start + m[2].length, kind: "clarity", text: m[2], fixes: [" "], rule: "double-space", reason: "Extra spaces between words." });
  });

  // could of → could have.
  each(/\b(could|should|would|must|might|may)( +)(of)\b/gi, (m) => {
    const start = m.index + m[1].length + m[2].length;
    push({ start, end: start + 2, kind: "grammar", text: m[3], fixes: ["have"], rule: "of-have", reason: `It's “${m[1].toLowerCase()} have” (it sounds like “of”).` });
  });

  // better then → better than.
  each(new RegExp(`\\b(${COMPARATIVE})( +)(then)\\b`, "gi"), (m) => {
    const start = m.index + m[1].length + m[2].length;
    push({ start, end: start + 4, kind: "grammar", text: m[3], fixes: [matchCase(m[3], "than")], rule: "then-than", reason: "Comparisons use “than”." });
  });

  // to much → too much: only where the word ends the phrase ("to late.", "to much to do", "to hard for me").
  // "talk to many people" (a word follows) is left alone.
  each(new RegExp(`\\b(to)( +)(${TOO_NEXT})\\b(?=\\s*(?:[.,!?;:]|$|\\s(?:to|for)\\b))`, "gi"), (m) => {
    if (/\b(?:back|up|down|from|due|close|next|used|go|going|got|come|came|get|went|listen|talk|turn|move|switch|change|set|reply)\s+$/i.test(text.slice(Math.max(0, m.index - 12), m.index))) return;
    push({ start: m.index, end: m.index + 2, kind: "grammar", text: m[1], fixes: [matchCase(m[1], "too")], rule: "to-too", reason: `“Too” means more than enough (“too ${m[3].toLowerCase()}”).` });
  });

  // your welcome → you're welcome.
  each(/\b(your)( +)(welcome|right|wrong|going|gonna|not|doing|being|so|very|kidding|amazing|awesome|the best)\b/gi, (m) => {
    push({ start: m.index, end: m.index + 4, kind: "grammar", text: m[1], fixes: [matchCase(m[1], "you're")], rule: "your-youre", reason: "“You're” is short for “you are”." });
  });

  // its a / its been → it's.
  each(/\b(its)( +)(a|an|not|been|going|gonna|just|done|ok|okay|fine|time|all|so|really|too|very|still|about|like|the|my|your|been|getting|working|broken|over|true|hard|easy|weird|cool|good|bad)\b/gi, (m) => {
    push({ start: m.index, end: m.index + 3, kind: "grammar", text: m[1], fixes: [matchCase(m[1], "it's")], rule: "its-its", reason: "“It's” is short for “it is” or “it has”." });
  });

  // lets go → let's go (but "it lets you", "that lets us").
  each(new RegExp(`\\b(lets)( +)(${LETS_NEXT})\\b`, "gi"), (m) => {
    const prev = text.slice(Math.max(0, m.index - 16), m.index);
    if (/\b(it|this|that|which|who|he|she|app|tool|one|feature|thing)\s+$/i.test(prev)) return;
    push({ start: m.index, end: m.index + 4, kind: "grammar", text: m[1], fixes: [matchCase(m[1], "let's")], rule: "lets", reason: "“Let's” is short for “let us”." });
  });

  // Wordy phrases.
  for (const [re, fix, why] of WORDY) {
    re.lastIndex = 0;
    each(re, (m) => push({ start: m.index, end: m.index + m[0].length, kind: "clarity", text: m[0], fixes: [matchCase(m[0], fix)], rule: "wordy", reason: why }));
  }

  // Filler words from talking: "um", "uh". The fix removes the word and the comma/space with it.
  each(/(^|\s)(um+|uh+|erm|uhm)(,?)(\s+|$)/gi, (m) => {
    const lead = m[1].length;
    const start = m.index + lead;
    const atStart = start === 0 || /[.!?]\s*$/.test(text.slice(0, start));
    const end = m.index + m[0].length;
    push({ start, end, kind: "clarity", text: text.slice(start, end), fixes: [""], rule: "filler", reason: atStart ? "A filler word from talking." : "A filler word from talking." });
  });
}
