#!/usr/bin/env python3
"""Celeste's offline voice: local speech-to-text and text-to-speech.

The Console keeps the cloud voice (ElevenLabs / Edge via Hermes) and the
browser's speech recognition as primary. When those are unreachable it hands
the work to this process instead:

  STT  faster-whisper (CTranslate2, CPU int8), model base.en by default
  TTS  Kokoro-82M (ONNX, CPU int8), a soft blended voice, slowed a touch

It runs from its own uv venv (default ~/bin/celeste-voice,
override with CELESTE_VOICE_HOME), so Hermes updates never touch it.

  python local_voice.py serve [--port 18491]     loopback HTTP server
      GET  /health   -> {"ok": true, ...}
      POST /tts      {"text": "..."}               -> audio/wav
      POST /stt      raw audio body (wav/webm/...)  -> {"text": "...", "seconds": n}
  python local_voice.py tts "text" out.wav         one-shot (testing)
  python local_voice.py stt clip.wav               one-shot (testing)

Models load lazily on first use and the server exits after IDLE seconds with
no requests (default 15 min), so it costs no RAM while the cloud is fine.
"""
from __future__ import annotations

import io
import json
import os
import re
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOME = Path(os.environ.get("CELESTE_VOICE_HOME") or Path.home() / "bin" / "celeste-voice")
MODELS = HOME / "models"
DEFAULTS = {
    # Blend: warm (bella) + breathy, close-mic (nicole). Slower = relaxed late-night pacing.
    "voice": "af_bella:0.55,af_nicole:0.45",
    "speed": 0.9,
    "lang": "en-us",
    "peak": 0.7,  # soft: never full scale
    "stt_model": "base.en",
    "threads": 4,
    "idle_seconds": 900,
}


def config() -> dict:
    cfg = dict(DEFAULTS)
    try:
        cfg.update(json.loads((HOME / "config.json").read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    return cfg


CFG = config()
_tts_lock = threading.Lock()  # separate locks: a slow Whisper load never blocks speech
_stt_lock = threading.Lock()
_tts = None
_stt = None
_last = time.time()


# --- TTS -------------------------------------------------------------------
def _kokoro():
    global _tts
    if _tts is None:
        from kokoro_onnx import Kokoro
        model = next((MODELS / n for n in ("kokoro-v1.0.int8.onnx", "kokoro-v1.0.onnx") if (MODELS / n).exists()), None)
        if model is None:
            raise RuntimeError(f"Kokoro model missing in {MODELS}")
        _tts = Kokoro(str(model), str(MODELS / "voices-v1.0.bin"))
    return _tts


def _style(k, spec: str):
    """'af_bella:0.55,af_nicole:0.45' -> weighted voice style; a plain name works too."""
    parts = [p.split(":") for p in spec.split(",") if p.strip()]
    if len(parts) == 1 and len(parts[0]) == 1:
        return parts[0][0].strip()
    total = sum(float(w) for _, w in parts) or 1.0
    return sum(k.get_voice_style(n.strip()) * (float(w) / total) for n, w in parts)


def _clean(text: str) -> str:
    text = re.sub(r"```.*?```", " ", text, flags=re.S)
    text = re.sub(r"[*_#`>|~]+", " ", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"https?://\S+", "a link", text)
    return re.sub(r"\s+", " ", text).strip()


def _sentences(text: str, limit: int = 300) -> list[str]:
    out, cur = [], ""
    for s in re.split(r"(?<=[.!?;:])\s+", text):
        if len(cur) + len(s) + 1 > limit and cur:
            out.append(cur)
            cur = s
        else:
            cur = f"{cur} {s}".strip()
    if cur:
        out.append(cur)
    return out


def synthesize(text: str, voice: str | None = None, speed: float | None = None) -> bytes:
    import numpy as np
    text = _clean(text)
    if not text:
        raise ValueError("nothing to say")
    with _tts_lock:
        k = _kokoro()
        style = _style(k, voice or CFG["voice"])
        pieces, rate = [], 24000
        for chunk in _sentences(text):
            audio, rate = k.create(chunk, voice=style, speed=float(speed or CFG["speed"]), lang=CFG["lang"])
            pieces += [audio, np.zeros(int(rate * 0.18), dtype=np.float32)]  # a breath between sentences
    audio = np.concatenate(pieces) if pieces else np.zeros(1, dtype=np.float32)
    peak = float(np.max(np.abs(audio))) or 1.0
    audio = audio * (float(CFG["peak"]) / peak)
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


# --- STT -------------------------------------------------------------------
def _whisper():
    global _stt
    if _stt is None:
        from faster_whisper import WhisperModel
        name, threads = CFG["stt_model"], int(CFG["threads"])
        try:  # offline first: the model is normally already in the HF cache
            _stt = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=threads, local_files_only=True)
        except Exception:
            _stt = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=threads)
    return _stt


def _wav_to_16k(audio: bytes):
    """PCM WAV -> mono float32 at 16 kHz with numpy only (the browser sends WAV). Skips
    PyAV, whose current release breaks faster-whisper's decoder (metadata_errors)."""
    import numpy as np
    with wave.open(io.BytesIO(audio), "rb") as w:
        ch, width, rate, frames = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.readframes(w.getnframes())
    if width == 2:
        x = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 4:
        x = np.frombuffer(frames, dtype="<i4").astype(np.float32) / 2147483648.0
    elif width == 1:
        x = (np.frombuffer(frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        raise ValueError(f"unsupported WAV sample width {width}")
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    if rate != 16000 and len(x):
        n = int(round(len(x) * 16000 / rate))
        x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)
    return x


def transcribe(audio: bytes) -> dict:
    t0 = time.time()
    src = _wav_to_16k(audio) if audio[:4] == b"RIFF" else io.BytesIO(audio)
    with _stt_lock:
        m = _whisper()
        segments, info = m.transcribe(src, language="en", beam_size=1, vad_filter=True,
                                      condition_on_previous_text=False)
        text = " ".join(s.text.strip() for s in segments).strip()
    return {"text": text, "seconds": round(time.time() - t0, 3), "duration": round(getattr(info, "duration", 0.0), 2)}


# --- server ----------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):  # quiet
        pass

    def _send(self, code: int, body: bytes, ctype: str = "application/json"):
        self.send_response(code)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, obj: dict):
        self._send(code, json.dumps(obj).encode())

    def do_GET(self):
        if self.path.startswith("/health"):
            self._json(200, {"ok": True, "pid": os.getpid(), "tts_loaded": _tts is not None,
                             "stt_loaded": _stt is not None, "voice": CFG["voice"], "stt_model": CFG["stt_model"]})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        global _last
        _last = time.time()
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        try:
            if self.path.startswith("/tts"):
                req = json.loads(body or b"{}")
                self._send(200, synthesize(str(req.get("text") or ""), req.get("voice"), req.get("speed")), "audio/wav")
            elif self.path.startswith("/stt"):
                if not body:
                    return self._json(400, {"error": "audio required"})
                self._json(200, transcribe(body))
            elif self.path.startswith("/warm"):
                synthesize("Ready.")
                silence = io.BytesIO()
                with wave.open(silence, "wb") as w:
                    w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(b"\0\0" * 16000)
                transcribe(silence.getvalue())  # loads whisper and its VAD
                self._json(200, {"ok": True})
            else:
                self._json(404, {"error": "not found"})
        except Exception as e:  # report, don't die
            self._json(500, {"error": f"{type(e).__name__}: {e}"})
        _last = time.time()


def serve(port: int):
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    idle = int(CFG["idle_seconds"])

    def reaper():
        while True:
            time.sleep(15)
            if idle > 0 and time.time() - _last > idle:
                os._exit(0)

    threading.Thread(target=reaper, daemon=True).start()
    srv.serve_forever()


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "serve":
        port = int(argv[argv.index("--port") + 1]) if "--port" in argv else int(os.environ.get("CELESTE_VOICE_PORT", 18491))
        serve(port)
        return 0
    if len(argv) >= 4 and argv[1] == "tts":
        t0 = time.time()
        Path(argv[3]).write_bytes(synthesize(argv[2]))
        print(json.dumps({"file": argv[3], "seconds": round(time.time() - t0, 3)}))
        return 0
    if len(argv) >= 3 and argv[1] == "stt":
        print(json.dumps(transcribe(Path(argv[2]).read_bytes())))
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
