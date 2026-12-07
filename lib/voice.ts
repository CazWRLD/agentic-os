/**
 * The assistant's voice in the Console. Speech is rendered by Hermes' own
 * text_to_speech tool under the profile the Console reports on, so the Console
 * sounds exactly like the assistant does in Hermes voice mode (same provider,
 * same voice, local Piper or otherwise). The Console never picks a voice itself.
 *
 * Offline fallback: when that fails, times out, or its cloud host can't be
 * reached, the clip is rendered by the local engine instead (lib/local-voice:
 * Kokoro, then Windows' own voice). After a cloud failure the cloud is skipped
 * for a minute, then tried again, so it comes back on its own.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { hermesHome, hermesRoot, profileInfo } from "./hermes-profile";
import { localVoiceInstalled, offlineSpeak, reachable, warmLocalVoice } from "./local-voice";

export const MAX_SPEECH_CHARS = 1500;

const SCRIPT = `
import json, sys
sys.stdin.reconfigure(encoding="utf-8")
from tools.tts_tool import text_to_speech_tool
r = text_to_speech_tool(text=sys.stdin.read())
print(r if isinstance(r, str) else json.dumps(r))
`;

function hermesPython(): { python: string; cwd: string } | null {
  const cwd = join(hermesRoot(), "hermes-agent");
  for (const p of [join(cwd, "venv", "Scripts", "python.exe"), join(cwd, "venv", "bin", "python")]) {
    if (existsSync(p)) return { python: p, cwd };
  }
  return null;
}

/** Last switch recorded by scripts/voice_switch.py (the `voice-switch` skill). */
function switchState(): { engine?: string; id?: string; name?: string; local?: boolean } {
  try {
    return JSON.parse(readFileSync(join(homedir(), ".hermes", "agentic-os", "voice.json"), "utf8"));
  } catch {
    return {};
  }
}

const LOCAL_ENGINES = new Set(["piper", "voicestudio", "neutts", "kittentts"]);

export function voiceStatus() {
  watchCloud();
  const { profile, tts } = profileInfo();
  const s = switchState();
  const same = !!tts.provider && s.engine === tts.provider;
  return {
    profile,
    ...tts,
    // Providers keep the voice under different keys (piper: voice, elevenlabs: voice_id, command: providers.<name>.voice).
    voice: tts.voice ?? (same ? s.id ?? null : null),
    name: same ? s.name ?? null : tts.voice,
    local: tts.provider ? LOCAL_ENGINES.has(tts.provider) : false,
    available: hermesPython() !== null && tts.provider !== null,
    fallback: voiceFallback(),
  };
}

const MIME: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/ogg" };
export type Speech = { audio: Buffer; type: string; source: "cloud" | "local"; engine: string };
const cache = new Map<string, Speech>();

/** Where each cloud provider lives: a TCP connect there tells us fast whether the cloud is reachable. */
const CLOUD_HOSTS: Record<string, string> = {
  elevenlabs: "api.elevenlabs.io",
  edge: "speech.platform.bing.com",
  openai: "api.openai.com",
  fishaudio: "api.fish.audio",
  minimax: "api.minimax.io",
  gemini: "generativelanguage.googleapis.com",
  mistral: "api.mistral.ai",
  xai: "api.x.ai",
  deepinfra: "api.deepinfra.com",
};
/** Cloud speech that hasn't finished by now is treated as down (a cold Hermes start on the HDD takes a while). */
const CLOUD_TIMEOUT_MS = Number(process.env.CELESTE_CLOUD_TTS_TIMEOUT_MS || 30_000);
/** After a cloud failure, go straight to the local voice for this long, then try the cloud again. */
const CLOUD_RETRY_MS = 60_000;
let cloudDownUntil = 0;
let cloudDownReason = "";

export function voiceFallback() {
  const down = Date.now() < cloudDownUntil;
  return { localInstalled: localVoiceInstalled(), cloudDown: down, reason: down ? cloudDownReason : null };
}

/**
 * While the Console runs, check every 30 s that the cloud voice's host answers.
 * When it stops, switch to the local voice right away and load its models, so
 * the first offline reply doesn't wait on a cold start from disk; when the host
 * is back, the cloud voice is used again on the next clip.
 */
let watching = false;
function watchCloud() {
  if (watching) return;
  watching = true;
  const t = setInterval(async () => {
    const provider = profileInfo().tts.provider;
    const host = provider && !LOCAL_ENGINES.has(provider) ? CLOUD_HOSTS[provider] : undefined;
    if (!host || !localVoiceInstalled()) return;
    const ok = await reachable(process.env.CELESTE_CLOUD_PROBE_HOST || host);
    if (!ok) markCloudDown(`${host} unreachable`);
    else if (cloudDownReason.endsWith("unreachable")) cloudDownUntil = 0;
  }, 30_000);
  t.unref?.();
}

function markCloudDown(reason: string) {
  const was = Date.now() < cloudDownUntil;
  cloudDownUntil = Date.now() + CLOUD_RETRY_MS;
  cloudDownReason = reason;
  if (!was) {
    console.warn(`[voice] cloud speech unavailable (${reason}); using the local voice for ${CLOUD_RETRY_MS / 1000}s`);
    void warmLocalVoice(); // load Kokoro and Whisper now, the mic will want Whisper next
  }
}

/** Render with Hermes' configured provider. `probeHost` set: give up as soon as that host is unreachable. */
async function hermesSpeak(clean: string, probeHost: string | null): Promise<{ audio: Buffer; type: string }> {
  const py = hermesPython();
  if (!py) throw new Error("Hermes Python runtime not found");
  const out = await new Promise<string>((resolve, reject) => {
    const child = spawn(py.python, ["-c", SCRIPT], {
      cwd: py.cwd,
      env: { ...process.env, HERMES_HOME: hermesHome(), PYTHONIOENCODING: "utf-8" },
      windowsHide: true,
    });
    let stdout = "", stderr = "", settled = false;
    const fail = (e: Error) => { if (settled) return; settled = true; clearTimeout(timer); child.kill(); reject(e); };
    const timer = setTimeout(() => fail(new Error("speech timed out")), probeHost ? CLOUD_TIMEOUT_MS : 60_000);
    if (probeHost) {
      void reachable(process.env.CELESTE_CLOUD_PROBE_HOST || probeHost).then((ok) => {
        if (!ok) fail(new Error(`${probeHost} unreachable`));
      });
    }
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => fail(e));
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim().split("\n").pop() || `speech exited ${code}`));
    });
    child.stdin.end(clean, "utf8");
  });

  const line = out.trim().split("\n").reverse().find((l) => l.startsWith("{"));
  const r = line ? (JSON.parse(line) as { success?: boolean; file_path?: string; error?: string }) : null;
  if (!r?.success || !r.file_path || !existsSync(r.file_path)) throw new Error(r?.error ?? "speech failed");
  return { audio: readFileSync(r.file_path), type: MIME[extname(r.file_path).toLowerCase()] ?? "audio/mpeg" };
}

function remember(key: string, result: Speech): Speech {
  if (cache.size >= 24) cache.delete(cache.keys().next().value!);
  cache.set(key, result);
  return result;
}

/**
 * Render `text` with the assistant's voice: the configured provider first, the
 * local voice if that fails. Throws with a readable message only when both do.
 */
export async function speak(text: string): Promise<Speech> {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, MAX_SPEECH_CHARS);
  if (!clean) throw new Error("nothing to say");
  const { provider, voice } = voiceStatus();

  const key = createHash("sha1").update(`${hermesHome()}|${provider}|${voice}|${clean}`).digest("hex");
  const localKey = createHash("sha1").update(`local|${clean}`).digest("hex");
  const hit = cache.get(key);
  if (hit) return hit;

  const cloud = !!provider && !LOCAL_ENGINES.has(provider);
  let primaryError: Error | null = null;
  if (!cloud || Date.now() >= cloudDownUntil) {
    try {
      const r = await hermesSpeak(clean, cloud ? CLOUD_HOSTS[provider!] ?? null : null);
      if (cloud) cloudDownUntil = 0;
      return remember(key, { ...r, source: cloud ? "cloud" : "local", engine: provider ?? "default" });
    } catch (e) {
      primaryError = e as Error;
      if (cloud) markCloudDown(primaryError.message);
    }
  }

  if (!localVoiceInstalled() && process.platform !== "win32") throw primaryError ?? new Error("cloud voice unavailable");
  const cached = cache.get(localKey);
  if (cached) return cached;
  try {
    const r = await offlineSpeak(clean);
    const result: Speech = { audio: r.audio, type: r.type, source: "local", engine: r.engine };
    return r.engine === "kokoro" ? remember(localKey, result) : result; // don't pin the stopgap voice
  } catch (e) {
    throw new Error(`${primaryError ? `${primaryError.message}; ` : ""}local voice failed: ${(e as Error).message}`);
  }
}
