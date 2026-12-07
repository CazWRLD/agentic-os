/**
 * Celeste's offline voice. The cloud stays primary (Hermes TTS with ElevenLabs
 * or Edge, the browser's speech recognition); this module is what takes over
 * when the cloud can't be reached.
 *
 *   TTS  Kokoro-82M (ONNX, CPU) through scripts/local_voice.py
 *   STT  faster-whisper base.en (CPU int8) through the same process
 *   last resort TTS: Windows' built-in SAPI voice (no install, always offline)
 *
 * local_voice.py runs from its own uv venv (CELESTE_VOICE_HOME, default
 * ~/bin/celeste-voice) as a loopback server on CELESTE_VOICE_PORT (18491). It
 * starts on first need, keeps its models warm, and exits by itself after 15 idle
 * minutes, so it costs no RAM while the cloud is fine.
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";

const PORT = Number(process.env.CELESTE_VOICE_PORT || 18491);
const BASE = `http://127.0.0.1:${PORT}`;

export function localVoiceHome(): string {
  return process.env.CELESTE_VOICE_HOME || join(homedir(), "bin", "celeste-voice");
}

function runtime(): { python: string; script: string } | null {
  const home = localVoiceHome();
  const python = [join(home, ".venv", "Scripts", "python.exe"), join(home, ".venv", "bin", "python")].find(existsSync);
  const script = join(process.cwd(), "scripts", "local_voice.py");
  return python && existsSync(script) ? { python, script } : null;
}

export function localVoiceInstalled(): boolean {
  return runtime() !== null;
}

async function healthy(ms = 800): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(ms) });
    return r.ok;
  } catch {
    return false;
  }
}

let starting: Promise<boolean> | null = null;

/** Start local_voice.py if it isn't running. Resolves true once it answers /health. */
export function ensureLocalVoice(waitMs = 90_000): Promise<boolean> {
  if (starting) return starting;
  starting = (async () => {
    if (await healthy()) return true;
    const rt = runtime();
    if (!rt) return false;
    const child = spawn(rt.python, [rt.script, "serve", "--port", String(PORT)], {
      cwd: localVoiceHome(),
      env: { ...process.env, CELESTE_VOICE_HOME: localVoiceHome(), HF_HUB_OFFLINE: "1", PYTHONIOENCODING: "utf-8" },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      if (await healthy()) return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  })().finally(() => { starting = null; });
  return starting;
}

/** Load both models now (fire and forget), so the first offline reply doesn't pay for it. */
export async function warmLocalVoice(): Promise<boolean> {
  if (!(await ensureLocalVoice())) return false;
  try {
    const r = await fetch(`${BASE}/warm`, { method: "POST", signal: AbortSignal.timeout(300_000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function loaded(): Promise<{ tts: boolean; stt: boolean } | null> {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) });
    const j = (await r.json()) as { tts_loaded?: boolean; stt_loaded?: boolean };
    return { tts: !!j.tts_loaded, stt: !!j.stt_loaded };
  } catch {
    return null;
  }
}

/** Kokoro speech as WAV. Throws if the local engine can't be reached or fails. */
export async function localSpeak(text: string, timeoutMs = 120_000): Promise<Buffer> {
  if (!(await ensureLocalVoice())) throw new Error("local voice engine not available");
  const r = await fetch(`${BASE}/tts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `local tts ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Whisper transcript of a WAV clip. */
export async function localTranscribe(audio: Buffer, timeoutMs = 120_000): Promise<{ text: string; seconds: number }> {
  if (!(await ensureLocalVoice())) throw new Error("local speech recognition not available");
  const r = await fetch(`${BASE}/stt`, {
    method: "POST",
    headers: { "content-type": "audio/wav" },
    body: new Uint8Array(audio),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = (await r.json().catch(() => ({}))) as { text?: string; seconds?: number; error?: string };
  if (!r.ok) throw new Error(j.error ?? `local stt ${r.status}`);
  return { text: j.text ?? "", seconds: j.seconds ?? 0 };
}

/** Windows' built-in voice: worse, but instant and needs nothing. Soft and a touch slow. */
export async function sapiSpeak(text: string): Promise<Buffer> {
  if (process.platform !== "win32") throw new Error("SAPI is Windows-only");
  const dir = mkdtempSync(join(tmpdir(), "celeste-sapi-"));
  const out = join(dir, "say.wav");
  const ps =
    "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
    "try { $s.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Female) } catch {}; " +
    `$s.Rate = -1; $s.Volume = 80; $s.SetOutputToWaveFile('${out.replace(/'/g, "''")}'); ` +
    "$s.Speak([Console]::In.ReadToEnd()); $s.Dispose()";
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true });
      const timer = setTimeout(() => { child.kill(); reject(new Error("SAPI timed out")); }, 45_000);
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`SAPI exited ${code}`));
      });
      child.stdin.end(text, "utf8");
    });
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Best offline speech available right now. Kokoro if its model is loaded. If
 * it's still cold (the first load from this disk takes a while), Windows' voice
 * renders the clip at the same time and whichever is usable first wins: Kokoro
 * if it lands within `coldWaitMs`, else Windows. Kokoro keeps loading for the
 * next clip either way.
 */
export async function offlineSpeak(text: string, coldWaitMs = 8_000): Promise<{ audio: Buffer; type: string; engine: string }> {
  if (!runtime()) return { audio: await sapiSpeak(text), type: "audio/wav", engine: "sapi" };
  const state = await loaded();
  const kokoro = localSpeak(text).then((audio) => ({ audio, type: "audio/wav", engine: "kokoro" }));
  if (state?.tts) return kokoro;
  kokoro.catch(() => { /* keeps warming for the next clip */ });
  const sapi = sapiSpeak(text).then((audio) => ({ audio, type: "audio/wav", engine: "sapi" }));
  sapi.catch(() => {});
  const early = await Promise.race([kokoro.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), coldWaitMs))]);
  if (early) return early;
  return Promise.any([sapi, kokoro]).catch(() => { throw new Error("no local voice could render this"); });
}

/** Can we open a TCP connection to `host:443` within `ms`? A cheap "is the cloud there" probe. */
export function reachable(host: string, ms = 2500): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port: 443 });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(ms, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}
