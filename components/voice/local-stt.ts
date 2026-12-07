"use client";

/**
 * Offline speech recognition for every mic in the app.
 *
 * The mic normally uses the browser's Web Speech API. In Edge and Chrome that
 * recognizer runs in the vendor's cloud, so with the internet down it fails with
 * a "network" error and Celeste goes deaf. `resilientRecognizer` wraps it with
 * the same interface: it uses the browser recognizer while it works and, on a
 * "network" error (or when the browser reports it's offline), records the
 * utterance itself and has local Whisper transcribe it via /api/voice/transcribe.
 *
 * The local path cuts utterances with a simple energy VAD: speech, then a pause,
 * is one result. It has no interim results; each utterance arrives final.
 */

export type RecResultEvent = { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> };
export type Rec = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: RecResultEvent) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null;
  start(): void; stop(): void; abort(): void;
};

/** After the browser recognizer fails with "network", go straight to local for this long. */
const CLOUD_RETRY_MS = 60_000;
let cloudDownUntil = 0;
let warmed = 0;

export function cloudSttDown(): boolean {
  return (typeof navigator !== "undefined" && navigator.onLine === false) || Date.now() < cloudDownUntil;
}

/** Load the local models before they're needed (the first load from disk is slow). */
export function warmLocalVoice() {
  if (Date.now() - warmed < 5 * 60_000) return;
  warmed = Date.now();
  void fetch("/api/voice/transcribe", { method: "PUT", credentials: "same-origin" }).catch(() => { /* best effort */ });
}

if (typeof window !== "undefined") window.addEventListener("offline", warmLocalVoice);

// Whisper's stock outputs for noise or silence: never treat these as speech.
const HALLUCINATION = /^(?:thank you\.?|thanks for watching!?|you\.?|bye\.?|\[.*\]|\(.*\)|[.!?,\s-]*)$/i;

const RATE = 16000;
const FRAME = 2048; // 128 ms at 16 kHz

function wav(chunks: Float32Array[], rate: number): Blob {
  let n = 0;
  for (const c of chunks) n += c.length;
  // Resample to 16 kHz if the context ignored the requested rate.
  const ratio = rate / RATE;
  const out = Math.floor(n / ratio);
  const buf = new ArrayBuffer(44 + out * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + out * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, out * 2, true);
  const flat = new Float32Array(n);
  let o = 0;
  for (const c of chunks) { flat.set(c, o); o += c.length; }
  for (let i = 0; i < out; i++) {
    const s = Math.max(-1, Math.min(1, flat[Math.floor(i * ratio)] ?? 0));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

/** Records from the mic and transcribes each utterance with local Whisper. Same surface as the Web Speech recognizer. */
export class LocalRecognizer implements Rec {
  lang = "en-US"; interimResults = true; continuous = false;
  onresult: Rec["onresult"] = null; onend: Rec["onend"] = null; onerror: Rec["onerror"] = null;

  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: ScriptProcessorNode | null = null;
  private ended = false;
  private stopping = false;
  private speech: Float32Array[] = [];
  private preroll: Float32Array[] = [];
  private speaking = false;
  private loud = 0;
  private quietMs = 0;
  private sinceStart = 0;
  private heardAny = false;
  private floor = 0.004;
  private queue: Promise<void> = Promise.resolve();
  private results: { isFinal: boolean; 0: { transcript: string } }[] = [];

  start() {
    void this.open();
  }

  private async open() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch (e) {
      const name = (e as DOMException)?.name;
      this.onerror?.({ error: name === "NotAllowedError" ? "not-allowed" : "audio-capture" });
      return this.finish();
    }
    if (this.ended) return this.release();
    let ctx: AudioContext;
    try { ctx = new AudioContext({ sampleRate: RATE }); } catch { ctx = new AudioContext(); }
    this.ctx = ctx;
    if (ctx.state === "suspended") {
      void ctx.resume();
      const kick = () => { void ctx.resume(); };
      window.addEventListener("pointerdown", kick, { once: true });
      window.addEventListener("keydown", kick, { once: true });
    }
    const src = ctx.createMediaStreamSource(this.stream);
    const node = ctx.createScriptProcessor(FRAME, 1, 1);
    this.node = node;
    node.onaudioprocess = (ev) => this.frame(new Float32Array(ev.inputBuffer.getChannelData(0)), ctx.sampleRate);
    src.connect(node);
    node.connect(ctx.destination); // ScriptProcessor only runs when connected; it outputs silence
  }

  private frame(x: Float32Array, rate: number) {
    if (this.ended || this.stopping) return;
    const ms = (x.length / rate) * 1000;
    this.sinceStart += ms;
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / x.length);
    const voiced = rms > Math.max(0.012, this.floor * 3);
    if (!voiced) this.floor = this.floor * 0.95 + rms * 0.05; // track the room's noise floor

    if (!this.speaking) {
      this.preroll.push(x);
      if (this.preroll.length > 3) this.preroll.shift();
      this.loud = voiced ? this.loud + 1 : 0;
      if (this.loud >= 2) { // ~250 ms of sound: someone is talking
        this.speaking = true;
        this.heardAny = true;
        this.speech = [...this.preroll];
        this.preroll = [];
        this.quietMs = 0;
      } else if (!this.continuous && !this.heardAny && this.sinceStart > 8000) {
        this.onerror?.({ error: "no-speech" });
        this.finish();
      }
      return;
    }
    this.speech.push(x);
    this.quietMs = voiced ? 0 : this.quietMs + ms;
    const len = this.speech.length * ms;
    if (this.quietMs >= (this.continuous ? 900 : 1200) || len > 30_000) this.cut(rate);
  }

  /** One utterance is complete: transcribe it (in order) and, unless continuous, end. */
  private cut(rate: number) {
    const clip = wav(this.speech, rate);
    this.speech = [];
    this.speaking = false;
    this.loud = 0;
    if (!this.continuous) { this.stopping = true; this.release(); }
    this.queue = this.queue.then(() => this.transcribe(clip));
    if (!this.continuous) void this.queue.then(() => this.finish());
  }

  private async transcribe(clip: Blob) {
    try {
      const r = await fetch("/api/voice/transcribe", { method: "POST", credentials: "same-origin", headers: { "content-type": "audio/wav" }, body: clip });
      const j = (await r.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!r.ok) { if (!this.ended) this.onerror?.({ error: r.status === 503 ? "local-stt-missing" : "local-stt-failed" }); return; }
      const text = (j.text ?? "").trim();
      if (!text || HALLUCINATION.test(text) || this.ended) return;
      this.results.push({ isFinal: true, 0: { transcript: this.results.length ? ` ${text}` : text } });
      this.onresult?.({ resultIndex: this.results.length - 1, results: this.results });
    } catch {
      if (!this.ended) this.onerror?.({ error: "local-stt-failed" });
    }
  }

  stop() {
    if (this.ended || this.stopping) return;
    this.stopping = true;
    const rate = this.ctx?.sampleRate ?? RATE;
    this.release();
    if (this.speaking && this.speech.length) {
      const clip = wav(this.speech, rate);
      this.speech = [];
      this.queue = this.queue.then(() => this.transcribe(clip));
    }
    void this.queue.then(() => this.finish());
  }

  abort() {
    if (this.ended) return;
    this.release();
    this.finish();
  }

  private release() {
    if (this.node) { this.node.onaudioprocess = null; this.node.disconnect(); this.node = null; }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  private finish() {
    if (this.ended) return;
    this.ended = true;
    this.release();
    setTimeout(() => this.onend?.(), 0);
  }
}

type RecCtor = new () => Rec;

/**
 * The browser recognizer with an offline fallback. Starts on the cloud
 * recognizer; if that reports "network" before it ends, the same session carries
 * on with LocalRecognizer, invisibly to the caller.
 */
export class ResilientRecognizer implements Rec {
  lang = "en-US"; interimResults = true; continuous = false;
  onresult: Rec["onresult"] = null; onend: Rec["onend"] = null; onerror: Rec["onerror"] = null;
  private inner: Rec | null = null;
  private done = false;

  constructor(private readonly Cloud: RecCtor | null) {}

  start() {
    this.done = false;
    if (!this.Cloud || cloudSttDown()) this.run(new LocalRecognizer(), false);
    else this.run(new this.Cloud(), true);
  }

  private run(r: Rec, cloud: boolean) {
    r.lang = this.lang;
    r.interimResults = this.interimResults;
    r.continuous = this.continuous;
    this.inner = r;
    let switching = false;
    r.onresult = (e) => { if (this.inner === r) this.onresult?.(e); };
    r.onerror = (e) => {
      if (this.inner !== r) return;
      if (cloud && e.error === "network" && !this.done) {
        switching = true; // the cloud recognizer can't be reached: carry on locally
        cloudDownUntil = Date.now() + CLOUD_RETRY_MS;
        warmLocalVoice();
        return;
      }
      this.onerror?.(e);
    };
    r.onend = () => {
      if (this.inner !== r) return;
      if (switching && !this.done) { this.run(new LocalRecognizer(), false); return; }
      this.inner = null;
      this.onend?.();
    };
    try { r.start(); } catch (e) {
      if (cloud) { cloudDownUntil = Date.now() + CLOUD_RETRY_MS; this.run(new LocalRecognizer(), false); return; }
      throw e;
    }
  }

  stop() { this.done = true; this.inner?.stop(); }
  abort() { this.done = true; this.inner?.abort(); }
}

/** The app's speech recognizer: the browser's (cloud) one, falling back to local Whisper. */
export function resilientRecognizer(): Rec | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor };
  const Cloud = w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
  if (!Cloud && !navigator.mediaDevices?.getUserMedia) return null;
  return new ResilientRecognizer(Cloud);
}
