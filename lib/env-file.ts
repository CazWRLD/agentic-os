/**
 * Safe editing of a Hermes profile's .env, plus API-key format checks. Pure (no I/O) so it is
 * tested with Node's type stripping: scripts/test_model_backups.mjs.
 *
 * The rules come from a real night of breakage: an Anthropic key pasted into OPENROUTER_API_KEY,
 * then a block of sample JavaScript, then a hand cleanup that wiped 8 unrelated keys. So:
 *   - a write changes ONE key and nothing else; verifyEnvChange() proves that line by line
 *     (every other assignment, comment and blank line identical and in order) or the save is refused;
 *   - a value is checked before it is saved: no code, quotes or whitespace, no other provider's key,
 *     and the provider's own prefix and length where it has one;
 *   - a secret never leaves the server: maskSecret() shows a short prefix and the length only.
 */

export type EnvLine =
  | { kind: "blank"; raw: string }
  | { kind: "comment"; raw: string }
  | { kind: "assign"; raw: string; name: string; value: string; exported: boolean }
  | { kind: "other"; raw: string };

const ASSIGN = /^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
export const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

function unquote(v: string): string {
  const t = v.trim();
  const m = t.match(/^(['"])(.*)\1$/);
  if (m) return m[2];
  return t.replace(/\s+#.*$/, ""); // inline comment after an unquoted value
}

/** Split keeping the file's own line ending, so an untouched line is byte-identical after a write. */
export function splitLines(text: string): { lines: string[]; eol: "\r\n" | "\n"; trailing: boolean } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const trailing = /\r?\n$/.test(text);
  const body = trailing ? text.replace(/\r?\n$/, "") : text;
  return { lines: body === "" && !trailing ? [] : body.split(/\r?\n/), eol, trailing };
}

export function parseEnv(text: string): EnvLine[] {
  return splitLines(text).lines.map((raw): EnvLine => {
    const t = raw.trim();
    if (!t) return { kind: "blank", raw };
    if (t.startsWith("#")) return { kind: "comment", raw };
    const m = raw.match(ASSIGN);
    if (m) return { kind: "assign", raw, name: m[2], value: unquote(m[3]), exported: !!m[1] };
    return { kind: "other", raw };
  });
}

/** Names with a value line (set or empty), in file order, duplicates included. */
export function envNames(text: string): string[] {
  return parseEnv(text).flatMap((l) => (l.kind === "assign" ? [l.name] : []));
}

/** The value the last assignment gives (what python-dotenv / Hermes ends up with). Server-side only. */
export function envValue(text: string, name: string): string | null {
  let v: string | null = null;
  for (const l of parseEnv(text)) if (l.kind === "assign" && l.name === name) v = l.value;
  return v;
}

/**
 * `text` with `name` set to `value`. Every existing assignment of that name gets the new value (so a
 * duplicate further down can't silently win); when there is none, one line is appended. Nothing else
 * in the file changes, including its line endings.
 */
export function setEnvKey(text: string, name: string, value: string): string {
  if (!ENV_NAME.test(name)) throw new Error(`"${name}" isn't a valid setting name.`);
  if (/[\r\n]/.test(value)) throw new Error("A key can't span lines.");
  const { lines, eol, trailing } = splitLines(text);
  let hit = false;
  const out = lines.map((raw) => {
    const m = raw.match(ASSIGN);
    if (!m || m[2] !== name || raw.trim().startsWith("#")) return raw;
    hit = true;
    return `${m[1] ?? ""}${name}=${value}`;
  });
  if (!hit) out.push(`${name}=${value}`);
  const body = out.join(eol);
  return hit ? body + (trailing ? eol : "") : body + eol;
}

export type EnvCheck = { ok: true } | { ok: false; reason: string; lost: string[]; added: string[] };

function count(names: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const n of names) m.set(n, (m.get(n) ?? 0) + 1);
  return m;
}

/**
 * Proves `after` differs from `before` only in `target`'s value: every other key name is still there
 * (same count), and every non-target line (assignments, comments, blanks) is unchanged and in order.
 * `expect` (optional) is the value `target` must end up with.
 */
export function verifyEnvChange(before: string, after: string, target: string, expect?: string): EnvCheck {
  const b = parseEnv(before);
  const a = parseEnv(after);
  const others = (ls: EnvLine[]) => ls.filter((l) => !(l.kind === "assign" && l.name === target)).map((l) => l.raw);
  const nb = count(b.flatMap((l) => (l.kind === "assign" && l.name !== target ? [l.name] : [])));
  const na = count(a.flatMap((l) => (l.kind === "assign" && l.name !== target ? [l.name] : [])));
  const lost = [...nb.keys()].filter((k) => (na.get(k) ?? 0) < (nb.get(k) ?? 0));
  const added = [...na.keys()].filter((k) => (nb.get(k) ?? 0) < (na.get(k) ?? 0));
  if (lost.length || added.length) {
    return { ok: false, reason: `Other settings would change: ${[...lost, ...added].join(", ")}.`, lost, added };
  }
  const ob = others(b);
  const oa = others(a);
  if (ob.length !== oa.length || ob.some((l, i) => l !== oa[i])) {
    const i = ob.findIndex((l, j) => l !== oa[j]);
    return { ok: false, reason: `Line ${i + 1} outside ${target} would change (a comment or another setting).`, lost: [], added: [] };
  }
  const t = a.filter((l): l is Extract<EnvLine, { kind: "assign" }> => l.kind === "assign" && l.name === target);
  if (!t.length) return { ok: false, reason: `${target} would be missing after the save.`, lost: [target], added: [] };
  if (expect !== undefined && t.some((l) => l.value !== expect)) {
    return { ok: false, reason: `${target} wouldn't hold the new value after the save.`, lost: [], added: [] };
  }
  return { ok: true };
}

/** Names present in `prev` that `now` no longer has (a cleanup that took too much). */
export function namesLost(prev: string[], now: string[]): string[] {
  const have = new Set(now);
  return [...new Set(prev)].filter((n) => !have.has(n));
}

// --------------------------------------------------------------------------
// Key formats
// --------------------------------------------------------------------------

export type KeyFormat = {
  /** Who issues it, for messages ("an OpenRouter key"). */
  label: string;
  /** Prefixes a key of this kind starts with; the first is shown when masking. */
  prefixes: string[];
  /** Exact shape when known. */
  pattern?: RegExp;
  /** What the pattern means, for the error message. */
  shape?: string;
  min?: number;
  max?: number;
};

/** Known key shapes, by the env var they go in. Order matters for whoseKey(): most specific first. */
export const KEY_FORMATS: Record<string, KeyFormat> = {
  anthropic: { label: "Anthropic", prefixes: ["sk-ant-"], pattern: /^sk-ant-[A-Za-z0-9_-]{80,200}$/, shape: "sk-ant- followed by about 100 letters, digits, - or _" },
  openrouter: { label: "OpenRouter", prefixes: ["sk-or-v1-", "sk-or-"], pattern: /^sk-or-v1-[0-9a-f]{64}$/, shape: "sk-or-v1- followed by 64 hex characters (73 in all)" },
  openai: { label: "OpenAI", prefixes: ["sk-proj-", "sk-svcacct-", "sk-"], min: 40, max: 300 },
  gemini: { label: "Google AI Studio", prefixes: ["AIza", "AQ."], pattern: /^(AIza[0-9A-Za-z_-]{35}|AQ\.[0-9A-Za-z_.-]{20,200})$/, shape: "AIza followed by 35 characters, or a newer AQ. key" },
  abliteration: { label: "abliteration.ai", prefixes: ["ak_"], pattern: /^ak_[A-Za-z0-9_-]{20,120}$/, shape: "ak_ followed by at least 20 letters, digits, - or _" },
  xai: { label: "xAI", prefixes: ["xai-"], pattern: /^xai-[A-Za-z0-9]{40,120}$/, shape: "xai- followed by letters and digits" },
  groq: { label: "Groq", prefixes: ["gsk_"], min: 40, max: 120 },
  elevenlabs: { label: "ElevenLabs", prefixes: ["sk_"], min: 40, max: 80 },
  huggingface: { label: "Hugging Face", prefixes: ["hf_"], min: 30, max: 80 },
  github: { label: "GitHub", prefixes: ["ghp_", "github_pat_"], min: 30, max: 120 },
};

/** Whose key a value looks like, by prefix (null when it carries no known prefix). */
export function whoseKey(value: string): string | null {
  const v = value.trim();
  // Specific prefixes before generic ones: sk-ant- / sk-or- before OpenAI's bare sk-.
  const order = ["anthropic", "openrouter", "abliteration", "xai", "groq", "huggingface", "github", "gemini", "elevenlabs", "openai"];
  for (const id of order) if (KEY_FORMATS[id].prefixes.some((p) => v.startsWith(p))) return id;
  return null;
}

const CODE_HINTS: [RegExp, string][] = [
  [/\s/, "it has spaces or line breaks in it"],
  [/["'`]/, "it has quote marks in it"],
  [/[(){}\[\];<>=,]/, "it looks like code, not a key"],
  [/\b(const|let|var|import|from|require|await|fetch|function|return|Bearer|Authorization|apiKey|headers)\b/i, "it looks like sample code, not a key"],
  [/^https?:/i, "that's a web address, not a key"],
  [/\$\{|process\.env|os\.environ/, "it looks like code, not a key"],
];

export type KeyCheck = { ok: true; masked: string } | { ok: false; error: string };

/**
 * Is `value` plausibly a key for `formatId` (a KEY_FORMATS id, or null for an unknown provider)?
 * Rejects code, quotes, whitespace and other providers' keys before checking the provider's own shape.
 */
export function checkKey(value: string, formatId: string | null): KeyCheck {
  const v = value;
  if (!v) return { ok: false, error: "Paste a key first." };
  if (/^\s*(export\s+)?[A-Z_][A-Z0-9_]*\s*=/.test(v)) return { ok: false, error: "That includes the setting name. Paste only the key, the part after the =." };
  for (const [re, why] of CODE_HINTS) if (re.test(v)) return { ok: false, error: `That can't be saved: ${why}. Copy only the key itself.` };
  if (/[^\x21-\x7e]/.test(v)) return { ok: false, error: "That has characters a key never has. Copy only the key itself." };
  const fmt = formatId ? KEY_FORMATS[formatId] : undefined;
  const who = whoseKey(v);
  if (who && formatId && who !== formatId) {
    return { ok: false, error: `That's ${article(KEY_FORMATS[who].label)} key, not ${article(fmt?.label ?? formatId)} one.` };
  }
  if (!fmt) {
    if (v.length < 16) return { ok: false, error: "That's too short to be a key." };
    if (v.length > 400) return { ok: false, error: "That's too long to be a key." };
    return { ok: true, masked: maskSecret(v) };
  }
  if (!fmt.prefixes.some((p) => v.startsWith(p))) {
    return { ok: false, error: `${fmt.label} keys start with ${fmt.prefixes[0]}. That one doesn't.` };
  }
  if (fmt.pattern && !fmt.pattern.test(v)) {
    return { ok: false, error: `That isn't the shape of ${article(fmt.label)} key (${fmt.shape}; this one has ${v.length} characters). It may be cut off.` };
  }
  if (fmt.min && v.length < fmt.min) return { ok: false, error: `That's too short for ${article(fmt.label)} key. It may be cut off.` };
  if (fmt.max && v.length > fmt.max) return { ok: false, error: `That's too long for ${article(fmt.label)} key.` };
  return { ok: true, masked: maskSecret(v) };
}

function article(label: string): string {
  return /^[AEIOU]/i.test(label) && !/^(Hugging|xAI)/.test(label) ? `an ${label}` : `a ${label}`;
}

/** "sk-or-v1-… (73 characters)": a known prefix (or 3 characters) and the length. Never more. */
export function maskSecret(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return "empty";
  const who = whoseKey(v);
  const known = who ? KEY_FORMATS[who].prefixes.find((p) => v.startsWith(p)) : undefined;
  let prefix = known ?? v.slice(0, 3);
  if (prefix.length > Math.floor(v.length / 3)) prefix = v.slice(0, Math.max(0, Math.min(3, Math.floor(v.length / 4))));
  return `${prefix}… (${v.length} characters)`;
}

const PLACEHOLDER = /^(your[_-]|<|xxx|changeme|replace|todo|none$|null$|placeholder|sk-\.\.\.|\.\.\.)/i;

export type EnvProblem = { name: string; problem: string };

/**
 * What's wrong with the key settings in a .env as it is now (names and masked shapes only):
 * another provider's key in the wrong place, code or quotes pasted in, placeholders, duplicates.
 * `formats` maps a key name to the KEY_FORMATS id it should hold.
 */
export function envProblems(text: string, formats: Record<string, string>): EnvProblem[] {
  const out: EnvProblem[] = [];
  const seen = new Map<string, number>();
  for (const l of parseEnv(text)) {
    if (l.kind !== "assign") continue;
    seen.set(l.name, (seen.get(l.name) ?? 0) + 1);
  }
  for (const [name, n] of seen) if (n > 1) out.push({ name, problem: `${name} is set ${n} times; the last one wins.` });
  for (const [name, fmt] of Object.entries(formats)) {
    const v = envValue(text, name);
    if (v === null || v === "") continue;
    if (PLACEHOLDER.test(v)) {
      out.push({ name, problem: `${name} holds a placeholder, not a key.` });
      continue;
    }
    const c = checkKey(v, fmt);
    if (!c.ok) out.push({ name, problem: `${name}: ${c.error}` });
  }
  return out;
}
