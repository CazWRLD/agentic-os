/**
 * Model backups (server-side only): the chain as configured, live tests, guided sign-ins, and the
 * gateway restart that makes Hermes pick up new keys.
 *
 *   chain        <profile>/config.yaml: model (main) then fallback_providers, in Hermes' order
 *   tests        scripts/model_backups.py under Hermes' Python (Hermes' own `fallback check` engine,
 *                main model included); results cached in ~/.hermes/agentic-os/backups-status.json
 *   sign-ins     OpenRouter: OAuth PKCE right here, the minted key goes straight into .env.
 *                Claude / Nous / ChatGPT: `hermes auth add <p> --type oauth`, its link and code shown
 *                in the app, any code it asks for typed into a masked box (sent to its stdin, never stored)
 *   keys         lib/env-store.ts (backup before every write, one key at a time, verified)
 *
 * Nothing here returns or logs a secret: test output is scrubbed in Python and again here.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import matter from "gray-matter";
import { hermesHome, hermesRoot } from "./hermes-profile";
import { checkKey, maskSecret } from "./env-file";
import { writeEnvKey } from "./env-store";
import {
  type ChainEntry, entryId, mergeStatus, type ProbeRow, providerInfo, type ProviderInfo, type SignInSummary, summarizeAuth,
} from "./backups-catalog";

const AOS = process.env.AGENTIC_OS_HOME ?? join(homedir(), ".hermes", "agentic-os");
const STATUS_FILE = join(AOS, "backups-status.json");
const SCRIPT = join(process.cwd(), "scripts", "model_backups.py");

/** Anything shaped like a credential, removed from text before it reaches the page. */
const SECRET_SHAPES = /(sk-[A-Za-z0-9_-]{8,}|ak_[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|AQ\.[0-9A-Za-z_-]{10,}|xai-[A-Za-z0-9]{8,}|gsk_[A-Za-z0-9]{8,}|Bearer\s+\S+|[A-Za-z0-9_-]{32,})/g;
export const scrub = (s: unknown, max = 300) => String(s ?? "").replace(SECRET_SHAPES, "***").slice(0, max);

// --------------------------------------------------------------------------
// The chain
// --------------------------------------------------------------------------

export type ChainRow = ChainEntry & { index: number; role: "primary" | "fallback"; id: string; info: ProviderInfo };

type Custom = Record<string, { base_url?: string; key_env?: string; name?: string }>;

function readConfig(): Record<string, unknown> {
  try {
    return matter(`---\n${readFileSync(join(hermesHome(), "config.yaml"), "utf8")}\n---\n`).data as Record<string, unknown>;
  } catch {
    return {};
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

export function readChain(): ChainRow[] {
  const cfg = readConfig();
  const custom = (cfg.providers && typeof cfg.providers === "object" ? cfg.providers : {}) as Custom;
  const out: ChainRow[] = [];
  const push = (role: ChainRow["role"], e: Record<string, unknown>) => {
    const entry: ChainEntry = { provider: str(e.provider), model: str(e.default ?? e.model) };
    if (e.base_url) entry.base_url = str(e.base_url);
    if (e.key_env) entry.key_env = str(e.key_env);
    out.push({ ...entry, index: out.length, role, id: entryId(entry), info: providerInfo(entry, custom) });
  };
  const m = cfg.model;
  if (m && typeof m === "object" && (m as Record<string, unknown>).provider) push("primary", m as Record<string, unknown>);
  const fb = Array.isArray(cfg.fallback_providers)
    ? cfg.fallback_providers
    : cfg.fallback_model && typeof cfg.fallback_model === "object" ? [cfg.fallback_model] : [];
  for (const e of fb) if (e && typeof e === "object" && (e as Record<string, unknown>).provider) push("fallback", e as Record<string, unknown>);
  return out;
}

/** Sign-ins and keys Hermes keeps in <profile>/auth.json, masked (see summarizeAuth). */
export function readSignIns(): Record<string, SignInSummary> {
  try {
    return summarizeAuth(JSON.parse(readFileSync(join(hermesHome(), "auth.json"), "utf8")));
  } catch {
    return {};
  }
}

// --------------------------------------------------------------------------
// Test results
// --------------------------------------------------------------------------

type StatusFile = {
  rows: Record<string, ProbeRow>;
  last_test?: { at: number; live: boolean; ok: boolean; error?: string };
  /** When a key or sign-in last changed (ms): Hermes needs a restart after this to use it. */
  changed_at?: number;
  changed?: string;
};

/** Note that credentials changed, so the page can offer the gateway restart. */
export function markChanged(what: string): void {
  try {
    const s = readStatus();
    writeStatus({ ...s, changed_at: Date.now(), changed: what });
  } catch { /* best effort */ }
}

export function readStatus(): StatusFile {
  try {
    const d = JSON.parse(readFileSync(STATUS_FILE, "utf8")) as StatusFile;
    return d && typeof d.rows === "object" ? d : { rows: {} };
  } catch {
    return { rows: {} };
  }
}

function writeStatus(s: StatusFile): void {
  mkdirSync(AOS, { recursive: true });
  const tmp = `${STATUS_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 1));
  renameSync(tmp, STATUS_FILE);
}

export function hermesPython(): string {
  if (process.env.HERMES_PYTHON) return process.env.HERMES_PYTHON;
  const venv = join(hermesRoot(), "hermes-agent", "venv");
  return process.platform === "win32" ? join(venv, "Scripts", "python.exe") : join(venv, "bin", "python");
}

/** The hermes CLI. HERMES_BIN overrides it; "|" separates argv parts (tests: "<python>|fake_hermes.py"). */
export function hermesBin(): string {
  if (process.env.HERMES_BIN) return process.env.HERMES_BIN;
  const root = hermesRoot();
  const cands = process.platform === "win32"
    ? [join(root, "hermes-agent", "venv", "Scripts", "hermes.exe"), join(root, "bin", "hermes.exe")]
    : [join(root, "hermes-agent", "venv", "bin", "hermes")];
  return cands.find((c) => existsSync(c)) ?? "hermes";
}

/** Env for child Hermes processes: this profile, unbuffered UTF-8 output. */
function hermesEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env, HERMES_HOME: hermesHome(), HERMES_AGENT_DIR: join(hermesRoot(), "hermes-agent"),
    PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", NO_COLOR: "1",
  };
  delete env.HERMES_PROFILE;
  return env;
}

export type TestJob = { id: string; live: boolean; only: number[] | null; started: number; ended?: number; state: "running" | "done" | "failed"; error?: string };
const G = globalThis as unknown as { __aosBackupTest?: TestJob; __aosSignins?: Map<string, SignInJob>; __aosPkce?: Map<string, Pkce> };

export const currentTest = () => G.__aosBackupTest ?? null;

/** Probe the chain (all of it, or `only` these indexes). One at a time; returns the running job. */
export function startTest(live: boolean, only: number[] | null): TestJob {
  const cur = G.__aosBackupTest;
  if (cur?.state === "running") return cur;
  const job: TestJob = { id: randomBytes(4).toString("hex"), live, only, started: Date.now(), state: "running" };
  G.__aosBackupTest = job;
  const args = [SCRIPT, "probe", ...(live ? ["--live"] : []), ...(only?.length ? ["--only", only.join(",")] : [])];
  let out = "";
  let child: ChildProcess;
  const finish = (state: TestJob["state"], error?: string) => {
    if (job.state !== "running") return;
    Object.assign(job, { state, error, ended: Date.now() });
    const s = readStatus();
    s.last_test = { at: Date.now(), live, ok: state === "done", error };
    if (state !== "done") writeStatus(s);
  };
  try {
    child = spawn(hermesPython(), args, { windowsHide: true, env: hermesEnv(), cwd: join(hermesRoot(), "hermes-agent") });
  } catch (e) {
    finish("failed", `Couldn't start the test: ${scrub((e as Error).message)}`);
    return job;
  }
  const timer = setTimeout(() => { child.kill(); finish("failed", "The test took over 4 minutes and was stopped."); }, 240_000);
  child.stdout?.on("data", (b) => { out += b; });
  child.stderr?.on("data", () => { /* Hermes notices; not shown (could be noisy, never needed) */ });
  child.on("error", (e) => { clearTimeout(timer); finish("failed", `Couldn't run Hermes' Python: ${scrub(e.message)}`); });
  child.on("close", () => {
    clearTimeout(timer);
    const line = out.split(/\r?\n/).reverse().find((l) => l.startsWith("RESULT "));
    if (!line) return finish("failed", "The test ended without a result.");
    try {
      const res = JSON.parse(line.slice(7)) as { error?: string; entries?: ProbeRow[] };
      if (res.error) return finish("failed", scrub(res.error));
      const rows = (res.entries ?? []).map((r) => ({ ...r, detail: r.detail ? scrub(r.detail, 220) : r.detail }));
      const s = readStatus();
      s.rows = mergeStatus(s.rows, rows);
      s.last_test = { at: Date.now(), live, ok: true };
      writeStatus(s);
      finish("done");
    } catch {
      finish("failed", "The test result couldn't be read.");
    }
  });
  return job;
}

// --------------------------------------------------------------------------
// Hermes-run sign-ins (Claude, Nous, ChatGPT)
// --------------------------------------------------------------------------

export type SignInJob = {
  id: string;
  provider: string;
  state: "running" | "done" | "failed" | "cancelled";
  started: number;
  ended?: number;
  /** The page to approve the sign-in on, and the code it asks for (device sign-ins). */
  url?: string;
  code?: string;
  /** Hermes is waiting for something typed (e.g. Claude's authorization code). */
  prompt?: string;
  lines: string[];
  error?: string;
  child?: ChildProcess;
};

const signins = (G.__aosSignins ??= new Map());
const OAUTH_PROVIDERS = new Set(["anthropic", "nous", "openai-codex"]);

export function signInView(j: SignInJob) {
  const { child: _c, ...rest } = j;
  void _c;
  return rest;
}

export function getSignIn(id: string) {
  return signins.get(id) ?? null;
}

export function startSignIn(provider: string): SignInJob | { refused: string } {
  if (!OAUTH_PROVIDERS.has(provider)) return { refused: `No guided sign-in for ${provider}.` };
  for (const j of signins.values()) if (j.state === "running") return { refused: "Another sign-in is still open. Finish or cancel it first." };
  const job: SignInJob = { id: randomBytes(5).toString("hex"), provider, state: "running", started: Date.now(), lines: [] };
  signins.set(job.id, job);
  let child: ChildProcess;
  try {
    const [bin, ...pre] = hermesBin().split("|");
    child = spawn(bin, [...pre, "auth", "add", provider, "--type", "oauth"], { windowsHide: true, env: hermesEnv() });
  } catch (e) {
    Object.assign(job, { state: "failed", error: scrub((e as Error).message), ended: Date.now() });
    return job;
  }
  job.child = child;
  let partial = "";
  const take = (chunk: string) => {
    partial += chunk.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    const parts = partial.split(/\r?\n/);
    partial = parts.pop() ?? "";
    for (const raw of parts) {
      const line = raw.trim();
      if (!line) continue;
      const url = line.match(/https?:\/\/\S+/)?.[0];
      if (url && !job.url && /open|visit|authori[sz]e|browser|url/i.test(line)) job.url = url.replace(/[).,]+$/, "");
      const code = line.match(/(?:enter|user)\s+code:?\s*([A-Z0-9][A-Z0-9-]{3,15})\b/i)?.[1];
      if (code) job.code = code;
      job.lines.push(scrub(line, 240));
      if (job.lines.length > 40) job.lines.shift();
      job.prompt = undefined;
    }
    // A prompt is a line with no newline yet that ends in ":" (Hermes is reading stdin).
    job.prompt = /:\s*$/.test(partial) && partial.trim().length < 120 ? scrub(partial.trim(), 120) : job.prompt;
  };
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  const timer = setTimeout(() => cancelSignIn(job.id, "The sign-in wasn't finished within 10 minutes."), 10 * 60_000);
  child.on("error", (e) => { clearTimeout(timer); Object.assign(job, { state: "failed", error: scrub(e.message), ended: Date.now() }); });
  child.on("close", (code) => {
    clearTimeout(timer);
    job.prompt = undefined;
    job.child = undefined;
    if (job.state !== "running") return;
    if (code === 0) {
      Object.assign(job, { state: "done", ended: Date.now() });
      markChanged(`${provider} sign-in`);
    }
    else Object.assign(job, { state: "failed", ended: Date.now(), error: job.lines.slice(-2).join(" ") || `Hermes stopped (exit ${code}).` });
  });
  return job;
}

/** Type a line into the sign-in (never stored, never logged). */
export function answerSignIn(id: string, text: string): { ok: boolean; error?: string } {
  const j = signins.get(id);
  if (!j || j.state !== "running" || !j.child?.stdin) return { ok: false, error: "That sign-in isn't waiting for anything." };
  const v = text.trim();
  if (!v || v.length > 2000 || /[\r\n]/.test(v)) return { ok: false, error: "Paste just the one code." };
  j.child.stdin.write(`${v}\n`);
  j.prompt = undefined;
  j.lines.push("(code sent)");
  return { ok: true };
}

export function cancelSignIn(id: string, why = "Cancelled."): boolean {
  const j = signins.get(id);
  if (!j || j.state !== "running") return false;
  Object.assign(j, { state: "cancelled", error: why, ended: Date.now(), prompt: undefined });
  try { j.child?.kill(); } catch { /* gone */ }
  return true;
}

// --------------------------------------------------------------------------
// OpenRouter OAuth PKCE (https://openrouter.ai/docs/guides/overview/auth/oauth)
// --------------------------------------------------------------------------

type Pkce = { verifier: string; at: number; state: "waiting" | "exchanging" | "done" | "failed"; error?: string; masked?: string; backup?: string; credits?: number | null };
const pkce = (G.__aosPkce ??= new Map());
const PKCE_TTL_MS = 10 * 60_000;
export const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function pkceChallenge(verifier: string): string {
  return b64url(createHash("sha256").update(verifier).digest());
}

/** A new sign-in: the URL to open. The nonce rides in the callback path (OpenRouter echoes no state). */
export function startOpenRouter(origin: string): { nonce: string; url: string } {
  for (const [k, v] of pkce) if (Date.now() - v.at > PKCE_TTL_MS) pkce.delete(k);
  const nonce = b64url(randomBytes(18));
  const verifier = b64url(randomBytes(48));
  pkce.set(nonce, { verifier, at: Date.now(), state: "waiting" });
  const callback = `${origin.replace(/\/$/, "")}/api/backups/openrouter/${nonce}`;
  const q = new URLSearchParams({ callback_url: callback, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" });
  return { nonce, url: `https://openrouter.ai/auth?${q}` };
}

export function openRouterState(nonce: string) {
  const p = pkce.get(nonce);
  if (!p) return null;
  const { verifier: _v, ...rest } = p;
  void _v;
  return rest;
}

/** The browser came back with ?code=: swap it for a key and save the key as OPENROUTER_API_KEY. */
export async function finishOpenRouter(nonce: string, code: string): Promise<{ ok: boolean; message: string }> {
  const p = pkce.get(nonce);
  if (!p || Date.now() - p.at > PKCE_TTL_MS) return { ok: false, message: "This sign-in link expired. Start again from Dark Horse." };
  if (p.state !== "waiting") return { ok: p.state === "done", message: p.state === "done" ? "Already connected." : "This sign-in link was already used." };
  if (!/^[A-Za-z0-9._~-]{4,512}$/.test(code)) {
    Object.assign(p, { state: "failed", error: "OpenRouter sent back no usable code." });
    return { ok: false, message: p.error! };
  }
  p.state = "exchanging";
  let key = "";
  try {
    const r = await fetch("https://openrouter.ai/api/v1/auth/keys", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, code_verifier: p.verifier, code_challenge_method: "S256" }),
      signal: AbortSignal.timeout(20_000),
    });
    if (r.status === 403) throw new Error("OpenRouter refused the sign-in code (used already, or older than 10 minutes). Start again.");
    if (!r.ok) throw new Error(`OpenRouter's key exchange failed (HTTP ${r.status}).`);
    key = String(((await r.json()) as { key?: string }).key ?? "").trim();
    if (!key) throw new Error("OpenRouter didn't send a key back.");
  } catch (e) {
    Object.assign(p, { state: "failed", error: scrub((e as Error).message) });
    return { ok: false, message: p.error! };
  }
  const shape = checkKey(key, "openrouter");
  if (!shape.ok) {
    Object.assign(p, { state: "failed", error: `OpenRouter sent a key in an unexpected shape (${maskSecret(key)}); it wasn't saved.` });
    return { ok: false, message: p.error! };
  }
  const saved = await writeEnvKey("OPENROUTER_API_KEY", key, "openrouter-signin");
  if (!saved.ok) {
    Object.assign(p, { state: "failed", error: saved.error });
    return { ok: false, message: saved.error };
  }
  const credits = await openRouterCredits(key);
  key = "";
  Object.assign(p, { state: "done", masked: saved.masked, backup: saved.backup, credits });
  markChanged("OpenRouter sign-in");
  return { ok: true, message: "OpenRouter is connected." };
}

/** Credits left on the account (null when OpenRouter won't say). Spends no tokens. */
async function openRouterCredits(key: string): Promise<number | null> {
  try {
    const r = await fetch("https://openrouter.ai/api/v1/credits", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const d = ((await r.json()) as { data?: { total_credits?: number; total_usage?: number } }).data;
    return typeof d?.total_credits === "number" && typeof d.total_usage === "number" ? Math.round((d.total_credits - d.total_usage) * 100) / 100 : null;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------
// Opening pages in the user's own browser
// --------------------------------------------------------------------------

/** Only pages this feature links to may be opened from the server. */
const OPENABLE = /^https:\/\/([a-z0-9-]+\.)*(openrouter\.ai|anthropic\.com|claude\.ai|nousresearch\.com|chatgpt\.com|openai\.com|google\.com|deepseek\.com|x\.ai|abliteration\.ai)(\/|$)/i;

export function openInBrowser(url: string): boolean {
  if (!OPENABLE.test(url) || /[\s"'`<>]/.test(url)) return false;
  try {
    const child = process.platform === "win32"
      ? spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore", windowsHide: true })
      : spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// --------------------------------------------------------------------------
// Restart
// --------------------------------------------------------------------------

/** When the gateway last started (ms), from its pid file. */
export function gatewayStartedAt(): number | null {
  try {
    return statSync(join(hermesHome(), "gateway.pid")).mtimeMs;
  } catch {
    return null;
  }
}
