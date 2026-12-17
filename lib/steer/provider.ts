/**
 * Server-only model access for Steer. Talks straight to a fast OpenAI-compatible endpoint (not the Hermes
 * agent, whose full turns take 20-50 s), because steering only feels right at hundreds of words a second.
 *
 * Keys are read from the Hermes profile's .env (or the process env) on the server and never leave it.
 * Pick order: STEER_PROVIDER if set, else the first provider whose key exists:
 *   CEREBRAS_API_KEY  -> Cerebras gpt-oss-120b (fastest; what the original demo used)
 *   GROQ_API_KEY      -> Groq openai/gpt-oss-120b
 *   OPENROUTER_API_KEY-> OpenRouter openai/gpt-oss-120b, sorted by throughput
 *   GEMINI_API_KEY    -> Gemini OpenAI-compatible endpoint, gemini-3.5-flash-lite
 * STEER_MODEL overrides the model id. With no key the page runs on the offline simulator.
 */
import { readEnvText } from "@/lib/env-store";
import { envValue } from "@/lib/env-file";

export type ProviderId = "cerebras" | "groq" | "openrouter" | "gemini";
type Provider = { id: ProviderId; label: string; url: string; keyName: string; model: string; extra?: Record<string, unknown> };

const PROVIDERS: Provider[] = [
  { id: "cerebras", label: "Cerebras", url: "https://api.cerebras.ai/v1/chat/completions", keyName: "CEREBRAS_API_KEY", model: "gpt-oss-120b", extra: { reasoning_effort: "low" } },
  { id: "groq", label: "Groq", url: "https://api.groq.com/openai/v1/chat/completions", keyName: "GROQ_API_KEY", model: "openai/gpt-oss-120b", extra: { reasoning_effort: "low" } },
  {
    id: "openrouter",
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    keyName: "OPENROUTER_API_KEY",
    model: "openai/gpt-oss-120b",
    extra: { provider: { sort: "throughput" }, reasoning: { effort: "low", exclude: true } },
  },
  { id: "gemini", label: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", keyName: "GEMINI_API_KEY", model: "gemini-3.5-flash-lite" },
];

function envOf(name: string): string | null {
  const fromProcess = process.env[name]?.trim();
  if (fromProcess) return fromProcess;
  try {
    return envValue(readEnvText(), name)?.trim() || null;
  } catch {
    return null;
  }
}

export type Resolved = { provider: Provider; key: string; model: string } | null;

/** The provider Steer will use right now, or null for the offline simulator. */
export function resolveProvider(): Resolved {
  const forced = envOf("STEER_PROVIDER")?.toLowerCase();
  if (forced === "sim" || forced === "offline") return null;
  const candidates = forced ? PROVIDERS.filter((p) => p.id === forced) : PROVIDERS;
  for (const provider of candidates) {
    const key = envOf(provider.keyName);
    if (key) return { provider, key, model: envOf("STEER_MODEL") || provider.model };
  }
  return null;
}

/** What the page may know: names only, never a key. */
export function providerInfo() {
  const r = resolveProvider();
  return {
    simulated: !r,
    provider: r?.provider.label ?? "offline simulator",
    model: r?.model ?? "lorem",
    available: PROVIDERS.filter((p) => envOf(p.keyName)).map((p) => p.label),
    keyNames: PROVIDERS.map((p) => p.keyName),
  };
}

export type ChatRequest = { system: string; user: string; temperature: number; maxTokens: number; signal?: AbortSignal };

/** Streams content deltas from the resolved provider. Throws on HTTP errors (message never includes the key). */
export async function* streamChat(r: NonNullable<Resolved>, req: ChatRequest): AsyncGenerator<string> {
  const res = await fetch(r.provider.url, {
    method: "POST",
    signal: req.signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${r.key}` },
    body: JSON.stringify({
      model: r.model,
      stream: true,
      temperature: req.temperature,
      max_tokens: req.maxTokens,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.user },
      ],
      ...r.provider.extra,
    }),
  });
  if (!res.ok || !res.body) {
    const detail = (await res.text().catch(() => "")).replaceAll(r.key, "***").slice(0, 300);
    throw new Error(`${r.provider.label} ${res.status}: ${detail}`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buf += value;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const data = line.startsWith("data:") ? line.slice(5).trim() : "";
        if (!data || data === "[DONE]") continue;
        try {
          const json = JSON.parse(data) as { choices?: { delta?: { content?: string } }[]; error?: { message?: string } };
          if (json.error) throw new Error(`${r.provider.label}: ${json.error.message ?? "stream error"}`);
          const c = json.choices?.[0]?.delta?.content;
          if (c) yield c;
        } catch (e) {
          if (e instanceof Error && e.message.startsWith(r.provider.label)) throw e;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function completeChat(r: NonNullable<Resolved>, req: ChatRequest): Promise<string> {
  let out = "";
  for await (const d of streamChat(r, req)) out += d;
  return out;
}
