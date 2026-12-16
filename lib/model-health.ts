/**
 * Is the model reachable, and if not, why, in plain words.
 *
 * Two sources, neither spends a token:
 *   1. Hermes' own credential pool (<profile>/auth.json): what each provider's
 *      key last returned (ok, 401, 402 out of credits, cooldown) and OAuth expiry.
 *   2. The Console's last run (~/.hermes/agentic-os/model-status.json): the error
 *      a Chat or voice-dock turn hit, cleared by the next turn that succeeds.
 *      This covers custom providers that keep no pool entry.
 *
 * explainModelError() turns the raw provider error a run returns into a
 * sentence the user can act on. Server-side only (reads files).
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import matter from "gray-matter";
import { hermesHome, profileEnv, profileName } from "./hermes-profile";
import { type FallbackTier, overlayFallbackStatus, parseFallbackStatus, tierSummary } from "./fallback-tiers";

export type ProviderState = "ok" | "down" | "unknown";

export type ProviderHealth = {
  provider: string;
  model: string | null;
  role: "primary" | "fallback";
  state: ProviderState;
  /** Plain-language reason when not ok. */
  reason?: string;
  /** What to do about it. */
  fix?: string;
  /** Fallback tier from scripts/fallback_tiers.py's last check (backup, burst, reserve). */
  tier?: FallbackTier;
};

export type ModelHealth = {
  /** ok: primary works. degraded: primary down, a fallback looks usable. down: nothing usable. */
  state: "ok" | "degraded" | "down" | "unknown";
  summary: string;
  fix?: string;
  providers: ProviderHealth[];
  /** The last Chat / voice-dock turn that failed on the model, if no turn has succeeded since. */
  lastError?: { at: number; message: string };
};

type PoolEntry = {
  label?: string;
  auth_type?: string;
  last_status?: string | null;
  last_status_at?: number | null;
  last_error_code?: number | string | null;
  last_error_message?: string | null;
  failure_reason?: string | null;
  expires_at_ms?: number | null;
  refresh_token?: string | null;
};

const STATUS_FILE = join(homedir(), ".hermes", "agentic-os", "model-status.json");
/** Tier-labelled `hermes fallback check` result, written by scripts/fallback_tiers.py status. */
const FALLBACK_STATUS_FILE = join(homedir(), ".hermes", "agentic-os", "fallback-status.json");
/** A pool entry's failure older than this is stale: Hermes retries after its cooldown. */
const POOL_ERROR_TTL_MS = 6 * 60 * 60 * 1000;
/** A Console run failure older than this no longer drives the banner. */
const RUN_ERROR_TTL_MS = 2 * 60 * 60 * 1000;

const PROVIDER_ENV: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  google: "GOOGLE_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
};

const CREDIT_PAGES: Record<string, string> = {
  openrouter: "https://openrouter.ai/settings/credits",
  anthropic: "https://console.anthropic.com/settings/billing",
  openai: "https://platform.openai.com/settings/organization/billing",
};

function hermesCmd(args: string): string {
  const p = profileName();
  return p === "default" ? `hermes ${args}` : `hermes -p ${p} ${args}`;
}

function readYaml(path: string): Record<string, unknown> {
  try {
    return matter(`---\n${readFileSync(path, "utf8")}\n---\n`).data as Record<string, unknown>;
  } catch {
    return {};
  }
}

function readPool(): Record<string, PoolEntry[]> {
  try {
    const auth = JSON.parse(readFileSync(join(hermesHome(), "auth.json"), "utf8")) as {
      credential_pool?: Record<string, PoolEntry[]>;
    };
    return auth.credential_pool ?? {};
  } catch {
    return {};
  }
}

// --------------------------------------------------------------------------
// Raw provider error -> plain language
// --------------------------------------------------------------------------

export type ExplainedError = { summary: string; fix?: string; raw: string };

/** Providers people sign in to, rather than paste a key for, and the command that does it. */
const SIGN_IN: Record<string, { name: string; cmd: string }> = {
  anthropic: { name: "Claude", cmd: "auth add anthropic" },
  "openai-codex": { name: "ChatGPT", cmd: "auth add openai-codex" },
  nous: { name: "Nous", cmd: "model" },
};

function signIn(provider: string, expired: boolean): { reason: string; fix: string } {
  const s = SIGN_IN[provider] ?? { name: provider, cmd: `auth add ${provider}` };
  return {
    reason: expired ? `The ${s.name} sign-in expired.` : `Not signed in to ${s.name}.`,
    fix: `Sign in: run \`${hermesCmd(s.cmd)}\` in a terminal.`,
  };
}

function providerIn(raw: string): string | null {
  const m =
    raw.match(/provider=([\w-]+)/) ??
    raw.match(/\b(openrouter|anthropic|openai|gemini|deepseek|xai|abliteration)\b/i);
  return m ? m[1].toLowerCase() : null;
}

export function explainModelError(input: unknown): ExplainedError {
  const raw = String(input ?? "").trim();
  const prov = providerIn(raw);
  const who = prov ? ` (${prov})` : "";

  if (!raw) {
    return {
      summary: "The model sent back an empty reply.",
      fix: "This usually means the provider failed quietly. Check Settings > Model, or try again in a minute.",
      raw,
    };
  }
  if (/ECONNREFUSED|fetch failed|Failed to connect to run events|socket hang up|UND_ERR/i.test(raw)) {
    return {
      summary: "Hermes isn't answering, so nothing reached the model.",
      fix: "The Dark Horse tray app restarts it within a minute. If there's no tray icon, open Dark Horse from the Start menu.",
      raw,
    };
  }
  if (/gateway_auth_failed|Invalid gateway API key/i.test(raw)) {
    return {
      summary: "The Console's key for Hermes doesn't match the gateway's API_SERVER_KEY.",
      fix: "Make hermes_token in ~/.hermes/agentic-os/config.json match API_SERVER_KEY in the Hermes profile's .env, or remove hermes_token.",
      raw,
    };
  }
  const none = raw.match(/No (\w+) credentials found/i);
  if (none) {
    const s = signIn(none[1].toLowerCase(), false);
    return { summary: s.reason, fix: s.fix, raw };
  }
  if (/API key expired/i.test(raw)) {
    return {
      summary: `The API key expired${who}.`,
      fix: `Put a new key in the Hermes profile's .env, then restart Hermes from the tray icon.`,
      raw,
    };
  }
  if (/OAuth access token has expired|token has expired|refresh token|invalid_grant|re-?authenticate/i.test(raw)) {
    const s = signIn(prov ?? "anthropic", true);
    return { summary: s.reason, fix: s.fix, raw };
  }
  if (/\b402\b|requires more credits|insufficient[_ ](credit|balance|quota|funds)|credit balance is too low|billing account|payment required/i.test(raw)) {
    const page = prov ? CREDIT_PAGES[prov] : undefined;
    return {
      summary: `The model account is out of credits${who}.`,
      fix: page
        ? `Add credits at ${page}, then run \`${hermesCmd(`auth reset ${prov}`)}\`.`
        : `Add credits with the provider, or switch models with \`${hermesCmd("model")}\`.`,
      raw,
    };
  }
  if (/invalid_api_key|invalid x-api-key|API key is invalid|incorrect api key|authentication_error|\b401\b|unauthorized/i.test(raw)) {
    return {
      summary: `The model provider rejected its API key${who}.`,
      fix: `Put a working key in the Hermes profile's .env (or run \`${hermesCmd(`auth add ${prov ?? "<provider>"}`)}\`), then restart Hermes from the tray icon.`,
      raw,
    };
  }
  if (/\b403\b|permission_denied|forbidden/i.test(raw)) {
    return {
      summary: `The model provider refused this request${who}: the key lacks access to this model.`,
      fix: `Pick a model the key can use: \`${hermesCmd("model")}\`.`,
      raw,
    };
  }
  if (/\b429\b|rate.?limit|too many requests|overloaded|\b529\b/i.test(raw)) {
    return {
      summary: `The model provider is rate limiting or overloaded${who}.`,
      fix:
        "Hermes already backed off and tried the backup models, so they couldn't answer either. " +
        `Send again in a minute; to see which backups are down run \`${hermesCmd("fallback check")}\`.`,
      raw,
    };
  }
  if (/credential pool is exhausted|no available entries/i.test(raw)) {
    return {
      summary: "Every saved key for this model failed recently and is cooling down.",
      fix: `Fix the key, then clear the cooldown: \`${hermesCmd("auth reset <provider>")}\`.`,
      raw,
    };
  }
  if (/model[^.]{0,40}not (found|exist)|unknown model|\b404\b/i.test(raw)) {
    return {
      summary: `The provider doesn't offer the configured model${who}.`,
      fix: `Pick another model: \`${hermesCmd("model")}\`.`,
      raw,
    };
  }
  const first = raw.split(/\r?\n/)[0].slice(0, 300);
  return { summary: first, raw };
}

const RATE_LIMIT = /rate limiting or overloaded/;

/**
 * Hermes reports only the last thing it tried. When the main model couldn't answer at all and the
 * last backup hit a rate limit, "wait a minute" is wrong advice: name what's wrong with the main one.
 */
function causeOf(input: unknown): ExplainedError {
  const e = explainModelError(input);
  if (!RATE_LIMIT.test(e.summary)) return e;
  const main = providerList().providers[0];
  if (main?.state !== "down" || !main.reason || RATE_LIMIT.test(main.reason)) return e;
  return { summary: `${main.reason} The backup models couldn't answer either.`, fix: main.fix, raw: e.raw };
}

/** One line for a chat bubble or the voice dock. */
export function modelErrorMessage(input: unknown): string {
  const e = causeOf(input);
  return e.fix ? `${e.summary} ${e.fix}` : e.summary;
}

// --------------------------------------------------------------------------
// Last run outcome (written by /api/chat and /api/brain/ask)
// --------------------------------------------------------------------------

type RunStatus = { at: number; ok: boolean; message?: string };

function readRunStatus(): RunStatus | null {
  try {
    return JSON.parse(readFileSync(STATUS_FILE, "utf8")) as RunStatus;
  } catch {
    return null;
  }
}

/** Record how the last model turn went. Failures here never break the turn. */
export function recordModelRun(ok: boolean, message?: string): void {
  try {
    const prev = readRunStatus();
    if (ok && prev?.ok) return; // nothing changed; skip the write
    mkdirSync(join(homedir(), ".hermes", "agentic-os"), { recursive: true });
    const tmp = `${STATUS_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify({ at: Date.now(), ok, message: ok ? undefined : message }));
    renameSync(tmp, STATUS_FILE);
  } catch {
    /* best effort */
  }
}

// --------------------------------------------------------------------------
// Provider health from the credential pool
// --------------------------------------------------------------------------

function entryDown(e: PoolEntry, now: number): { down: boolean; reason?: string; raw?: string } {
  if (e.auth_type === "oauth" && e.expires_at_ms && e.expires_at_ms < now && !e.refresh_token) {
    return { down: true, raw: "OAuth access token has expired" };
  }
  const status = (e.last_status ?? "").toLowerCase();
  if (!status || status === "ok") return { down: false };
  // A dead sign-in never comes back by itself, however long ago it died.
  if (status === "dead") return { down: true, raw: "invalid_grant" };
  const at = e.last_status_at ? e.last_status_at * 1000 : 0;
  if (at && now - at > POOL_ERROR_TTL_MS) return { down: false };
  const raw = [e.last_error_code, e.failure_reason, e.last_error_message].filter(Boolean).join(" ");
  return { down: true, raw: raw || status };
}

function providerHealth(
  provider: string,
  model: string | null,
  role: ProviderHealth["role"],
  pool: Record<string, PoolEntry[]>,
  customProviders: Record<string, { key_env?: string }>,
  logins: Logins,
  now: number,
): ProviderHealth {
  const entries = pool[provider] ?? [];
  if (entries.length) {
    const checks = entries.map((e) => entryDown(e, now));
    if (checks.some((c) => !c.down)) return { provider, model, role, state: "ok" };
    const ex = explainModelError(`provider=${provider} ${checks[0].raw ?? ""}`);
    return { provider, model, role, state: "down", reason: ex.summary, fix: ex.fix };
  }
  // Sign-in providers keep their login in auth.json's own section, not the pool. One whose login was
  // refused keeps last_auth_error and loses its tokens.
  if (SIGN_IN[provider]) {
    const login = logins[provider];
    const env = PROVIDER_ENV[provider];
    if ((env && (process.env[env] || profileEnv(env))) || login?.tokens || login?.refresh_token || login?.access_token) {
      return { provider, model, role, state: "unknown" };
    }
    return { provider, model, role, state: "down", ...signIn(provider, !!login?.last_auth_error) };
  }
  // No pool entry: look for the key the provider reads.
  const custom = customProviders[provider];
  const envName = custom?.key_env ?? PROVIDER_ENV[provider];
  if (envName) {
    if (process.env[envName] || profileEnv(envName)) return { provider, model, role, state: "unknown" };
    return {
      provider, model, role, state: "down",
      reason: `No key for ${provider}: ${envName} isn't set.`,
      fix: `Add ${envName} to the Hermes profile's .env, then restart Hermes from the tray icon.`,
    };
  }
  return { provider, model, role, state: "unknown" };
}

type Logins = Record<string, { tokens?: unknown; refresh_token?: unknown; access_token?: unknown; last_auth_error?: unknown } | undefined>;

function readLogins(): Logins {
  try {
    return (JSON.parse(readFileSync(join(hermesHome(), "auth.json"), "utf8")) as { providers?: Logins }).providers ?? {};
  } catch {
    return {};
  }
}

/** The main model first, then each fallback, with what's wrong with it. */
function providerList(): { providers: ProviderHealth[] } {
  const now = Date.now();
  const cfg = readYaml(join(hermesHome(), "config.yaml"));
  const model = (cfg.model ?? {}) as { default?: string; provider?: string };
  const fallbacks = (Array.isArray(cfg.fallback_providers) ? cfg.fallback_providers : []) as Array<{
    provider?: string;
    model?: string;
    key_env?: string;
  }>;
  const custom = (cfg.providers ?? {}) as Record<string, { key_env?: string }>;
  const pool = readPool();
  const logins = readLogins();

  const providers: ProviderHealth[] = [];
  if (model.provider) providers.push(providerHealth(model.provider, model.default ?? null, "primary", pool, custom, logins, now));
  for (const f of fallbacks) {
    if (!f.provider) continue;
    const own = f.key_env ? { ...custom, [f.provider]: { key_env: f.key_env } } : custom;
    providers.push(providerHealth(f.provider, f.model ?? null, "fallback", pool, own, logins, now));
  }
  return { providers };
}

export function modelHealth(): ModelHealth {
  const now = Date.now();
  const listed = providerList().providers;
  const chainStatus = readFallbackStatus();
  // Where our own check already knows what's wrong, it has the exact fix; keep that over the generic one.
  const providers = overlayFallbackStatus(listed, chainStatus, now, `Run \`${hermesCmd("fallback check --live")}\` for details.`)
    .map((p, i) => (listed[i].state === "down" && p.state === "down" ? { ...p, reason: listed[i].reason, fix: listed[i].fix } : p));
  const tiers = tierSummary(chainStatus, now);
  const tierNote = tiers ? ` Backups: ${tiers}.` : "";

  const run = readRunStatus();
  const lastError =
    run && !run.ok && run.message && now - run.at < RUN_ERROR_TTL_MS ? { at: run.at, message: run.message } : undefined;

  const primary = providers[0];
  const fallbackUp = providers.slice(1).some((p) => p.state !== "down");

  if (lastError) {
    const ex = causeOf(lastError.message);
    return { state: "down", summary: ex.summary, fix: ex.fix, providers, lastError };
  }
  if (!primary) return { state: "unknown", summary: "No model is configured in Hermes.", fix: `Pick one: \`${hermesCmd("model")}\`.`, providers };
  if (primary.state !== "down") return { state: "ok", summary: `${primary.model ?? primary.provider} is ready.`, providers };
  if (fallbackUp) {
    return {
      state: "degraded",
      summary: `${primary.reason ?? "The main model is unavailable."} Replies come from the fallback model for now.${tierNote}`,
      fix: primary.fix,
      providers,
    };
  }
  return { state: "down", summary: `${primary.reason ?? "The model is unavailable."}${tierNote}`, fix: primary.fix, providers };
}

function readFallbackStatus() {
  try {
    return parseFallbackStatus(JSON.parse(readFileSync(FALLBACK_STATUS_FILE, "utf8")));
  } catch {
    return null;
  }
}

/** True when a build stamp file exists for the running dist dir. Exported for /api/health. */
export function readBuildStamp(): { build_id: string | null; stamp: Record<string, unknown> | null; dist_dir: string } {
  const dist = process.env.NEXT_DIST_DIR || ".next";
  const dir = join(process.cwd(), dist);
  let build_id: string | null = null;
  let stamp: Record<string, unknown> | null = null;
  try { build_id = readFileSync(join(dir, "BUILD_ID"), "utf8").trim(); } catch { /* dev server */ }
  try {
    if (existsSync(join(dir, "aos-build.json"))) stamp = JSON.parse(readFileSync(join(dir, "aos-build.json"), "utf8"));
  } catch { /* unreadable stamp */ }
  return { build_id, stamp, dist_dir: dist };
}
