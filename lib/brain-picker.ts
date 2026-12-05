import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import matter from "gray-matter";
import { hermesHome } from "./hermes-profile";

/**
 * The brains (model routes) Celeste can think with, for the chat header's picker.
 *
 * Global choice = the Hermes profile's `model:` block in config.yaml: the same two keys the
 * brain-switch skill sets with `hermes config set model.default / model.provider`, so voice and
 * the picker always agree. A thread can override it; overrides live in their own small file
 * (not the thread JSON, which a running turn rewrites from its own copy).
 *
 * Every turn captures its route when it starts and sends it to Hermes as the run's
 * model/provider, so a switch applies to the next message at once (no gateway restart) and
 * never changes a reply already in flight.
 */
export type Brain = {
  id: string; label: string; provider: string; model: string; local?: boolean; status?: "loaded" | "loading" | "cold";
  /** Why it can't answer right now (usage limit, credit): still pickable, the fallbacks answer meanwhile. */
  unavailable?: string;
};
export type Route = { model: string; provider: string };

type Cfg = {
  model?: { default?: string; provider?: string };
  model_aliases?: Record<string, { provider?: string; model?: string }>;
  providers?: Record<string, { base_url?: string }>;
};

const configPath = () => join(hermesHome(), "config.yaml");
const OVERRIDES = process.env.AGENTIC_OS_BRAINS_FILE ?? join(homedir(), ".hermes", "agentic-os", "thread-brains.json");

function readConfig(): Cfg {
  try {
    return matter(`---\n${readFileSync(configPath(), "utf8")}\n---\n`).data as Cfg;
  } catch {
    return {};
  }
}

/**
 * Why a provider's credentials can't answer right now, if they can't: Hermes benched every one
 * after an error (a 429 rate limit, credit, sign-in) and its retry time hasn't come yet.
 * (expires_at_ms is only when the sign-in token renews, not a limit.)
 */
function providerProblem(provider: string): string | undefined {
  try {
    const auth = JSON.parse(readFileSync(join(hermesHome(), "auth.json"), "utf8")) as {
      credential_pool?: Record<string, { last_status?: string | null; last_error_code?: number; last_error_reset_at?: number | null }[]>;
    };
    const pool = auth.credential_pool?.[provider] ?? [];
    const now = Date.now() / 1000;
    const benched = pool.filter((x) => x.last_status && x.last_status !== "ok" && (!x.last_error_reset_at || x.last_error_reset_at > now));
    if (!pool.length || benched.length < pool.length) return undefined;
    const until = Math.min(...benched.map((x) => x.last_error_reset_at ?? Infinity));
    const when = Number.isFinite(until)
      ? ` until ${new Date(until * 1000).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}`
      : "";
    const why = benched.some((x) => x.last_error_code === 429 || x.last_status === "exhausted") ? "paused after a rate limit" : "sign-in or credit problem";
    return `${why}${when}`;
  } catch {
    return undefined;
  }
}

const LABELS: Record<string, string> = {
  opus: "Claude Opus 5.5", sonnet: "Claude Sonnet 5.5", haiku: "Claude Haiku 5.5", chatgpt: "ChatGPT GPT-6 Luna", gpt: "ChatGPT GPT-6 Luna",
  "gemini-4": "Gemini 4 Hydrogen", gemini: "Gemini 3.8 Flash",
};
/**
 * Cloud routes proven with a real gateway call on this machine. Others configured in the profile
 * (Fable: no credit; Gemini via Nous: usage cap; abliteration.ai DeepSeek: billing error) stay out
 * until they answer; add them here once they do.
 */
const VERIFIED = new Set(["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5", "anthropic/claude-haiku-5-5", "openai-codex/gpt-6-luna",
  // Gemini straight from Google AI Studio (GEMINI_API_KEY in the profile .env). Picked only, never a fallback.
  "gemini/gemini-4-hydrogen", "gemini/gemini-3.8-flash"]);
/** Ollama tags Hermes can use: the 64k-context variants (tools need the long context). */
const LOCAL = [
  { tag: "huihui_ai/qwen3.5-abliterated:9b-64k", id: "qwen-abliterated", label: "Qwen 3.5 9B Abliterated (local)" },
  { tag: "qwen3.5:9b-64k", id: "qwen", label: "Qwen 3.5 9B (local)" },
];
const OLLAMA = "http://127.0.0.1:11434";

/** Local loads started from the picker (a cold load from this disk takes 5–10+ minutes). */
const warming: Map<string, number> = ((globalThis as unknown as { __aosWarming?: Map<string, number> }).__aosWarming ??= new Map());

async function ollama(path: string): Promise<string[] | null> {
  try {
    const r = await fetch(`${OLLAMA}/api/${path}`, { signal: AbortSignal.timeout(2000) });
    return ((await r.json()) as { models?: { name: string }[] }).models?.map((m) => m.name) ?? [];
  } catch {
    return null;
  }
}

/** Start loading a local model into memory and keep it there; returns at once. */
function warm(tag: string): void {
  if (warming.has(tag)) return;
  warming.set(tag, Date.now());
  void fetch(`${OLLAMA}/api/generate`, { method: "POST", body: JSON.stringify({ model: tag, prompt: "", keep_alive: -1 }), signal: AbortSignal.timeout(30 * 60_000) })
    .then((r) => r.text())
    .catch(() => {})
    .finally(() => warming.delete(tag));
}

function readOverrides(): Record<string, Route> {
  try {
    return JSON.parse(readFileSync(OVERRIDES, "utf8")) as Record<string, Route>;
  } catch {
    return {};
  }
}

function writeOverrides(all: Record<string, Route>): void {
  mkdirSync(dirname(OVERRIDES), { recursive: true });
  const tmp = `${OVERRIDES}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 1), "utf8");
  renameSync(tmp, OVERRIDES);
}

const sameRoute = (b: Brain, r?: Partial<Route>) => !!r && b.model === r.model && b.provider === r.provider;

export async function listBrains(threadId?: string): Promise<{ brains: Brain[]; active: string; thread: string; activeModel: string; activeProvider: string }> {
  const cfg = readConfig();
  const model = cfg.model ?? {};
  const out: Brain[] = [];
  for (const [id, a] of Object.entries(cfg.model_aliases ?? {})) {
    if (!a?.provider || !a?.model || id === "default") continue;
    if (!VERIFIED.has(`${a.provider}/${a.model}`)) continue;
    if (out.some((b) => sameRoute(b, a as Route))) continue;
    const problem = providerProblem(a.provider);
    out.push({ id, label: LABELS[id] ?? `${a.provider} · ${a.model}`, provider: a.provider, model: a.model, ...(problem ? { unavailable: problem } : {}) });
  }
  const rank = (b: Brain) => ["opus", "sonnet", "haiku"].indexOf(b.id) >>> 0; // Claude first, Opus on top
  out.sort((x, y) => rank(x) - rank(y));
  // Local Qwen through the profile's own Ollama provider (custom:<name>).
  const local = Object.entries(cfg.providers ?? {}).find(([, p]) => /(127\.0\.0\.1|localhost):11434/.test(p?.base_url ?? ""))?.[0];
  const pulled = local ? await ollama("tags") : null;
  if (local && pulled) {
    const resident = (await ollama("ps")) ?? [];
    for (const l of LOCAL) {
      if (!pulled.includes(l.tag)) continue;
      out.push({
        id: l.id, label: l.label, provider: `custom:${local}`, model: l.tag, local: true,
        status: resident.includes(l.tag) ? "loaded" : warming.has(l.tag) ? "loading" : "cold",
      });
    }
  }
  let active = out.find((b) => sameRoute(b, { model: model.default, provider: model.provider }))?.id;
  if (!active && model.default) {
    // Whatever the profile is set to (e.g. switched by voice to a route not in this list) still shows.
    out.unshift({ id: "profile", label: `Profile setting (${model.default})`, provider: model.provider ?? "", model: model.default });
    active = "profile";
  }
  const o = threadId ? readOverrides()[threadId] : undefined;
  const thread = o ? out.find((b) => sameRoute(b, o))?.id ?? "" : "";
  return { brains: out, active: active ?? "", thread, activeModel: model.default ?? "", activeProvider: model.provider ?? "" };
}

/** A thread's own brain, if it was given one (otherwise Hermes uses the profile's global model). */
export function threadRoute(threadId?: string): Route | undefined {
  const o = threadId ? readOverrides()[threadId] : undefined;
  return o?.model && o.provider ? o : undefined;
}

/**
 * The route a new turn in this thread runs on: the thread's own choice if it has one,
 * otherwise the profile's global model. Read once at turn start.
 */
export function routeFor(threadId?: string): Route | undefined {
  const o = threadId ? readOverrides()[threadId] : undefined;
  if (o?.model && o.provider) return o;
  const m = readConfig().model;
  return m?.default && m.provider ? { model: m.default, provider: m.provider } : undefined;
}

/** Set (or with "" clear) a thread's own brain. */
export async function setThreadBrain(threadId: string, id: string): Promise<{ thread: string; error?: string }> {
  const all = readOverrides();
  if (!id) {
    delete all[threadId];
    writeOverrides(all);
    return { thread: "" };
  }
  const b = (await listBrains()).brains.find((x) => x.id === id);
  if (!b) return { thread: "", error: "That brain isn't available for this profile." };
  all[threadId] = { model: b.model, provider: b.provider };
  writeOverrides(all);
  if (b.local && b.status === "cold") warm(b.model);
  return { thread: id };
}

/**
 * Switch the profile's global brain: rewrites only `default:` and `provider:` in the top-level
 * `model:` block (what `hermes config set model.default/model.provider` does), after copying
 * config.yaml to <profile>/backups. Other keys and the fallback chain are untouched.
 */
export async function applyBrain(id: string): Promise<{ active: string; error?: string }> {
  const info = await listBrains();
  if (id === info.active) return { active: id };
  const b = info.brains.find((x) => x.id === id);
  if (!b || b.id === "profile") return { active: info.active, error: "That brain isn't available for this profile." };
  const p = configPath();
  const raw = readFileSync(p, "utf8");
  const nl = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const start = lines.findIndex((l) => /^model:\s*$/.test(l));
  if (start < 0) return { active: info.active, error: "Could not find the profile's model settings." };
  let end = start + 1;
  while (end < lines.length && /^[ \t]+\S/.test(lines[end])) end++;
  const providerChanged = info.activeProvider !== b.provider;
  const kept = lines.slice(start + 1, end).filter((l) => {
    const key = l.trim().split(":")[0];
    if (key === "default" || key === "provider") return false;
    // An endpoint that belonged to the old provider would send the new model to the wrong place.
    return !(providerChanged && (key === "base_url" || key === "api_mode"));
  });
  const block = ["model:", `  default: ${b.model}`, `  provider: ${b.provider}`, ...kept];
  const backups = join(hermesHome(), "backups");
  if (!existsSync(backups)) mkdirSync(backups, { recursive: true });
  copyFileSync(p, join(backups, `config.yaml.brain-${Date.now()}`));
  const tmp = `${p}.brain-switch.tmp`;
  writeFileSync(tmp, [...lines.slice(0, start), ...block, ...lines.slice(end)].join(nl), "utf8");
  renameSync(tmp, p);
  if (b.local && b.status === "cold") warm(b.model);
  return { active: id };
}
