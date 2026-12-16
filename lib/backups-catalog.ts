/**
 * Model backups: what each provider in the chain needs (sign-in or key, where to buy credits) and
 * how a test result reads. Pure (no I/O): tested by scripts/test_model_backups.mjs.
 */

export type BackupStatus =
  | "working"
  | "auth_invalid"
  | "no_credits"
  | "rate_limited"
  | "timeout"
  | "not_configured"
  | "no_access"
  | "model_unavailable"
  | "misconfigured"
  | "error"
  | "unchecked";

export type Tone = "ok" | "warn" | "bad" | "muted";

export const STATUS_TEXT: Record<BackupStatus, { label: string; tone: Tone }> = {
  working: { label: "Working", tone: "ok" },
  auth_invalid: { label: "Key or sign-in rejected (401)", tone: "bad" },
  no_credits: { label: "Out of credits", tone: "bad" },
  rate_limited: { label: "Rate-limited", tone: "warn" },
  timeout: { label: "Timed out", tone: "warn" },
  not_configured: { label: "Not set up", tone: "muted" },
  no_access: { label: "No access to this model", tone: "bad" },
  model_unavailable: { label: "Model not offered", tone: "bad" },
  misconfigured: { label: "Settings error", tone: "bad" },
  error: { label: "Failed", tone: "bad" },
  unchecked: { label: "Not tested yet", tone: "muted" },
};

/** One entry of the chain as the probe reports it (scripts/model_backups.py). */
export type ProbeRow = {
  index: number;
  role: "primary" | "fallback";
  provider: string;
  model: string;
  base_url?: string | null;
  key_env?: string | null;
  status: BackupStatus;
  error_class?: string | null;
  detail?: string | null;
  latency_ms?: number | null;
  checked_at: number; // unix seconds
  live: boolean;
  http?: number | null;
  reset_at?: number | null; // unix seconds
  credits?: { remaining?: number | null; balance?: number | null; usage?: number | null; limit?: number | null; free_tier?: boolean | null; http?: number } | null;
};

export type ChainEntry = { provider: string; model: string; base_url?: string; key_env?: string };

export const entryId = (e: { provider: string; model: string; base_url?: string | null }) =>
  `${e.provider.toLowerCase()}|${e.model}|${(e.base_url ?? "").replace(/\/+$/, "").toLowerCase()}`;

/**
 * Fold fresh probe rows into the cache. A live result always wins. A static one (no request sent)
 * only says whether credentials exist, so it replaces a live verdict only when it is decisive
 * (nothing configured, or a settings error) or when the live verdict was "not set up" and a key now exists.
 */
export function mergeStatus(cache: Record<string, ProbeRow>, fresh: ProbeRow[]): Record<string, ProbeRow> {
  const out = { ...cache };
  for (const r of fresh) {
    const id = entryId(r);
    const prev = out[id];
    if (r.live || !prev || !prev.live) { out[id] = r; continue; }
    if (r.status === "not_configured" || r.status === "misconfigured" || prev.status === "not_configured") out[id] = r;
  }
  return out;
}

// --------------------------------------------------------------------------
// Providers
// --------------------------------------------------------------------------

export type SignInMethod = "openrouter-pkce" | "hermes-oauth" | "paste";

export type ProviderInfo = {
  /** Provider id as configured. */
  id: string;
  name: string;
  /** The .env setting its key goes in, when it uses one. */
  envVar?: string;
  /** KEY_FORMATS id for checking a pasted key (null: generic checks only). */
  format: string | null;
  /** How to (re)connect it, best first. Empty: nothing to sign in to (a local model). */
  methods: SignInMethod[];
  /** Provider id for `hermes auth add <id> --type oauth`. */
  hermesOauth?: string;
  keysUrl?: string;
  billingUrl?: string;
  local?: boolean;
};

type Custom = Record<string, { base_url?: string; key_env?: string; name?: string } | undefined>;

const KNOWN: Record<string, Omit<ProviderInfo, "id">> = {
  anthropic: {
    name: "Claude (Anthropic)", envVar: "ANTHROPIC_API_KEY", format: "anthropic", methods: ["hermes-oauth", "paste"], hermesOauth: "anthropic",
    keysUrl: "https://console.anthropic.com/settings/keys", billingUrl: "https://console.anthropic.com/settings/billing",
  },
  openrouter: {
    name: "OpenRouter", envVar: "OPENROUTER_API_KEY", format: "openrouter", methods: ["openrouter-pkce", "paste"],
    keysUrl: "https://openrouter.ai/settings/keys", billingUrl: "https://openrouter.ai/settings/credits",
  },
  nous: { name: "Nous Portal", format: null, methods: ["hermes-oauth"], hermesOauth: "nous", billingUrl: "https://portal.nousresearch.com/billing" },
  "openai-codex": { name: "ChatGPT (Codex)", format: null, methods: ["hermes-oauth"], hermesOauth: "openai-codex" },
  gemini: {
    name: "Google Gemini", envVar: "GEMINI_API_KEY", format: "gemini", methods: ["paste"],
    keysUrl: "https://aistudio.google.com/apikey", billingUrl: "https://console.cloud.google.com/billing",
  },
  openai: {
    name: "OpenAI", envVar: "OPENAI_API_KEY", format: "openai", methods: ["paste"],
    keysUrl: "https://platform.openai.com/api-keys", billingUrl: "https://platform.openai.com/settings/organization/billing",
  },
  deepseek: {
    name: "DeepSeek", envVar: "DEEPSEEK_API_KEY", format: null, methods: ["paste"],
    keysUrl: "https://platform.deepseek.com/api_keys", billingUrl: "https://platform.deepseek.com/top_up",
  },
  xai: { name: "xAI", envVar: "XAI_API_KEY", format: "xai", methods: ["paste"], keysUrl: "https://console.x.ai", billingUrl: "https://console.x.ai" },
};

/** Hosts whose keys have a known shape, for custom providers. */
const HOSTS: [RegExp, Omit<ProviderInfo, "id" | "envVar">][] = [
  [/(^|\.)abliteration\.ai$/, { name: "abliteration.ai", format: "abliteration", methods: ["paste"], keysUrl: "https://abliteration.ai/console", billingUrl: "https://abliteration.ai/console" }],
  [/(^|\.)openrouter\.ai$/, { name: "OpenRouter (custom)", format: "openrouter", methods: ["paste"], keysUrl: "https://openrouter.ai/settings/keys", billingUrl: "https://openrouter.ai/settings/credits" }],
  [/(^|\.)anthropic\.com$/, { name: "Anthropic (custom)", format: "anthropic", methods: ["paste"], keysUrl: "https://console.anthropic.com/settings/keys", billingUrl: "https://console.anthropic.com/settings/billing" }],
  [/generativelanguage\.googleapis\.com$/, { name: "Google Gemini (custom)", format: "gemini", methods: ["paste"], keysUrl: "https://aistudio.google.com/apikey" }],
];

function host(url?: string): string {
  try {
    return url ? new URL(url).hostname.toLowerCase() : "";
  } catch {
    return "";
  }
}

const isLocal = (h: string) => /^(localhost|127\.|0\.0\.0\.0|\[::1\]|::1|192\.168\.|10\.)/.test(h);

/** What a chain entry needs, from its provider id, its own base_url/key_env, and config `providers:`. */
export function providerInfo(e: ChainEntry, custom: Custom = {}): ProviderInfo {
  const id = e.provider.toLowerCase();
  const own = custom[e.provider] ?? custom[id];
  const keyEnv = e.key_env || own?.key_env;
  const h = host(e.base_url || own?.base_url);
  if (KNOWN[id] && !keyEnv) return { id, ...KNOWN[id] };
  if (h && isLocal(h)) return { id, name: own?.name ?? "Local model", format: null, methods: [], local: true };
  const byHost = HOSTS.find(([re]) => re.test(h))?.[1];
  if (byHost) return { id, ...byHost, envVar: keyEnv, methods: keyEnv ? byHost.methods : [] };
  if (KNOWN[id]) return { id, ...KNOWN[id], envVar: keyEnv ?? KNOWN[id].envVar };
  return { id, name: own?.name ?? e.provider, envVar: keyEnv, format: null, methods: keyEnv ? ["paste"] : [] };
}

/** "in 4 min", "in 2 h", "now". */
export function inWords(seconds: number): string {
  if (seconds <= 30) return "now";
  if (seconds < 90 * 60) return `in ${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 36 * 3600) return `in ${Math.round(seconds / 3600)} h`;
  return `in ${Math.round(seconds / 86400)} days`;
}

/** "4 min ago", "2 h ago". */
export function agoWords(seconds: number): string {
  if (seconds < 60) return "just now";
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 36 * 3600) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

/** The one-line status a row shows, with the reset time for a rate limit. `now` in unix seconds. */
export function statusLine(r: Pick<ProbeRow, "status" | "reset_at" | "latency_ms" | "live" | "credits"> & { http?: number | null }, now: number): string {
  const base = STATUS_TEXT[r.status]?.label ?? r.status;
  if (r.status === "rate_limited" && (r.http === 503 || r.http === 529) && !r.reset_at) return "Provider overloaded (503) · try again soon";
  if (r.status === "rate_limited") {
    if (r.reset_at && r.reset_at > now) {
      const d = new Date(r.reset_at * 1000);
      const at = r.reset_at - now > 20 * 3600
        ? d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
        : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      return `${base} · resets ${at} (${inWords(r.reset_at - now)})`;
    }
    return `${base} · no reset time given`;
  }
  if (r.status === "working" && r.latency_ms) return `${base} · ${(r.latency_ms / 1000).toFixed(1)} s`;
  if (r.status === "unchecked" && !r.live) return "Credentials found · not tested yet";
  return base;
}

/** True when the account behind a row looks low on money (to put the billing link up front). */
export function lowCredits(r: Pick<ProbeRow, "status" | "credits">): boolean {
  if (r.status === "no_credits") return true;
  const c = r.credits;
  if (!c) return false;
  if (typeof c.balance === "number" && c.balance < 1) return true;
  return typeof c.remaining === "number" && c.remaining < 1;
}

/** What to do about a row, in a few words, given how the provider connects. */
export function nextStep(r: Pick<ProbeRow, "status">, info: ProviderInfo): string | null {
  switch (r.status) {
    case "working":
      return null;
    case "auth_invalid":
    case "not_configured":
      if (info.local) return "Start the local model server.";
      if (info.methods.includes("openrouter-pkce")) return "Sign in with OpenRouter (no key copying).";
      if (info.methods.includes("hermes-oauth")) return `Sign in to ${info.name} again.`;
      if (info.methods.includes("paste")) return `Paste a new ${info.name} key.`;
      return "Fix this provider in Hermes' config.";
    case "no_credits":
      return info.billingUrl ? `Add credits on ${info.name}'s billing page, then test again.` : "Add credits with the provider, then test again.";
    case "rate_limited":
      return "Wait for the reset, or let the next backup answer.";
    case "timeout":
      return "Test again; if it keeps timing out, the provider is struggling.";
    case "no_access":
    case "model_unavailable":
      return "Pick a model this account can use (hermes model / fallback list).";
    case "misconfigured":
      return "Check this entry in Hermes' config.yaml.";
    case "unchecked":
      return "Test it.";
    default:
      return "Test again; see the detail below.";
  }
}
