/**
 * Server side of the Control room (/control): one read-only health sweep of everything the
 * assistant leans on ("Doctor"), plus the vault in numbers. Nothing here restarts anything,
 * and the voice check says only whether a voice is set up, never a key.
 */
import { existsSync } from "node:fs";
import { getConfig } from "./config";
import { hermes } from "./hermes";
import { modelHealth, readBuildStamp } from "./model-health";
import { pendingOutbox } from "./chat-runs";
import { voiceStatus } from "./voice";
import { buildVaultGraph } from "./graph";

export type SystemState = "ok" | "warn" | "down" | "unknown";
export type SystemCheck = { id: string; label: string; state: SystemState; detail: string; href?: string };
export type VaultNumbers = {
  notes: number;
  links: number;
  groups: { name: string; count: number }[];
  hubs: { id: string; title: string; degree: number }[];
  words?: number;
};

async function ollama(): Promise<SystemCheck> {
  const host = (process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/$/, "");
  const url = /^https?:\/\//.test(host) ? host : `http://${host}`;
  try {
    const r = await fetch(`${url}/api/ps`, { signal: AbortSignal.timeout(1500), cache: "no-store" });
    if (!r.ok) return { id: "ollama", label: "Local model (Ollama)", state: "warn", detail: `answered ${r.status}` };
    const d = (await r.json()) as { models?: { name: string }[] };
    const loaded = d.models?.map((m) => m.name) ?? [];
    return { id: "ollama", label: "Local model (Ollama)", state: "ok", detail: loaded.length ? `loaded: ${loaded.join(", ")}` : "running, no model in memory" };
  } catch {
    return { id: "ollama", label: "Local model (Ollama)", state: "unknown", detail: "not answering on this PC (only needed for the local fallback)" };
  }
}

export async function systemChecks(): Promise<SystemCheck[]> {
  const out: SystemCheck[] = [];
  const build = readBuildStamp();
  out.push({ id: "console", label: "Console", state: "ok", detail: `up ${Math.round(process.uptime() / 60)} min${build.build_id ? ` · build ${build.build_id.slice(0, 8)}` : ""}` });

  const [status, local] = await Promise.all([
    hermes().status().catch(() => ({ running: false } as { running: boolean; gateway_state?: string; active_agents?: number })),
    ollama(),
  ]);
  out.push({
    id: "gateway", label: "Hermes gateway",
    state: status.running ? "ok" : "down",
    detail: status.running ? `${status.gateway_state ?? "running"}${status.active_agents ? ` · ${status.active_agents} active` : ""}` : "not reachable; chats queue until it's back",
  });

  try {
    const m = modelHealth();
    out.push({ id: "model", label: "Model chain", state: m.state === "ok" ? "ok" : m.state === "degraded" ? "warn" : m.state === "down" ? "down" : "unknown", detail: m.summary, href: "/backups" });
  } catch { out.push({ id: "model", label: "Model chain", state: "unknown", detail: "couldn't read", href: "/backups" }); }

  out.push(local);

  const vault = getConfig().vault_path;
  out.push({ id: "vault", label: "Vault", state: vault && existsSync(vault) ? "ok" : "down", detail: vault ? vault : "no vault set", href: "/wiki" });

  try {
    const v = voiceStatus();
    out.push({ id: "voice", label: "Voice", state: v.available ? "ok" : v.provider ? "warn" : "unknown", detail: v.provider ? `${v.provider}${v.name ? ` · ${v.name}` : ""}${v.local ? " (local)" : ""}` : "no voice set", href: "/settings" });
  } catch { out.push({ id: "voice", label: "Voice", state: "unknown", detail: "couldn't read", href: "/settings" }); }

  const queued = pendingOutbox().length;
  out.push({ id: "outbox", label: "Outbox", state: queued ? "warn" : "ok", detail: queued ? `${queued} message${queued === 1 ? "" : "s"} waiting to send` : "empty", href: "/chat" });
  return out;
}

let vaultCache: { at: number; v: VaultNumbers } | null = null;
export function vaultNumbers(): VaultNumbers {
  if (vaultCache && Date.now() - vaultCache.at < 120_000) return vaultCache.v;
  const g = buildVaultGraph();
  const v: VaultNumbers = {
    notes: g.nodes.length,
    links: g.links.length,
    groups: [...g.groups].sort((a, b) => b.count - a.count).slice(0, 8),
    hubs: g.hubs.slice(0, 6),
  };
  vaultCache = { at: Date.now(), v };
  return v;
}
