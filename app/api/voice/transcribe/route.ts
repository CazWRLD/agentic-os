import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { localTranscribe, localVoiceInstalled, warmLocalVoice } from "@/lib/local-voice";

/**
 * Offline speech-to-text. The mic normally uses the browser's speech recognition,
 * which needs the internet; when that fails, components/voice/local-stt records
 * the clip and sends it here, and local Whisper transcribes it on this machine.
 *   POST <audio/wav body>   → { text, seconds }
 *   PUT                     → load the local voice models now (when the network drops)
 *
 * Auth: the session token as usual, or a same-origin request from the Console's
 * own pages. The mic runs in windows that don't all hold the token (the orb), and
 * Sec-Fetch-Site is set by the browser itself, so another site can't fake it;
 * anything local that could forge it can read the token file anyway.
 */
const MAX_BYTES = 16 * 1024 * 1024; // ~8 minutes of 16 kHz mono

function allowed(req: NextRequest): boolean {
  return validateToken(req) || req.headers.get("sec-fetch-site") === "same-origin";
}

export async function POST(req: NextRequest) {
  if (!allowed(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!localVoiceInstalled()) return NextResponse.json({ error: "local speech recognition isn't installed" }, { status: 503 });
  const audio = Buffer.from(await req.arrayBuffer());
  if (!audio.length) return NextResponse.json({ error: "audio required" }, { status: 400 });
  if (audio.length > MAX_BYTES) return NextResponse.json({ error: "clip too long" }, { status: 413 });
  try {
    return NextResponse.json(await localTranscribe(audio));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}

export async function PUT(req: NextRequest) {
  if (!allowed(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!localVoiceInstalled()) return NextResponse.json({ ok: false, installed: false });
  void warmLocalVoice();
  return NextResponse.json({ ok: true, installed: true });
}
