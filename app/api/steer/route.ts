import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import {
  ATTENTION_SYSTEM,
  DIMENSION_SYSTEM,
  MAX_CONTROLS,
  MAX_LEADS,
  MENU_SIZE,
  REALIZE_SYSTEM,
  boxFromLine,
  completeMenu,
  continuationRequest,
  dimensionFromLine,
  dimensionUserMessage,
  freeAxes,
  linesOf,
  parseRealizations,
  realizeUserMessage,
  simulatedWords,
  sentencesOf,
  tailOf,
  trimmedContinuation,
  wordsOf,
  type Box,
  type Control,
  type Dimension,
  type Lead,
  type Realization,
} from "@/lib/steer/core";
import { completeChat, providerInfo, resolveProvider, streamChat } from "@/lib/steer/provider";

export const dynamic = "force-dynamic";

/**
 * Steer API (the page at /steer).
 *   GET                                   -> { simulated, provider, model, available, keyNames }  (never a key)
 *   POST { op: "continue", prefix, leads, controls }       -> text/plain stream of the continuation
 *   POST { op: "attention", text }                         -> { boxes: Box[] }   (1-3 key phrases)
 *   POST { op: "dimensions", text, leads, taken }          -> { dimensions: Dimension[] }
 *   POST { op: "realize", context, sentences, controls }   -> { results: Realization[] }
 * Every request is cancelled with the page's fetch (req.signal), so scrubbing back aborts upstream calls.
 */

const MAX_PREFIX = 40_000;

export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(providerInfo());
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const op = body.op;
  const sim = body.sim === true || !resolveProvider();
  try {
    if (op === "continue") return continueStory(req, body, sim);
    if (op === "attention") return NextResponse.json({ boxes: await attention(req, String(body.text ?? ""), sim) });
    if (op === "dimensions") return NextResponse.json({ dimensions: await dimensions(req, body, sim) });
    if (op === "realize") return NextResponse.json({ results: await realize(req, body, sim) });
    return NextResponse.json({ error: "op must be continue, attention, dimensions or realize" }, { status: 400 });
  } catch (e) {
    if (req.signal.aborted) return new NextResponse(null, { status: 499 });
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}

// ---------------------------------------------------------------------------- input hygiene

const str = (v: unknown, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");

function leadsOf(v: unknown): Lead[] {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, MAX_LEADS)
    .map((l) => l as Record<string, unknown>)
    .map((l) => ({ before: str(l.before, 200), keyword: str(l.keyword, 60), after: str(l.after, 200) }))
    .filter((l) => l.keyword.trim());
}

function dimensionOf(v: unknown): Dimension | null {
  const d = v as Record<string, unknown> | null;
  if (!d || typeof d.name !== "string") return null;
  const name = d.name.slice(0, 40);
  if (d.kind === "scale" && typeof d.low === "string" && typeof d.high === "string") return { name, kind: "scale", low: d.low.slice(0, 40), high: d.high.slice(0, 40) };
  if (d.kind === "choice" && Array.isArray(d.options)) {
    const options = d.options.filter((o): o is string => typeof o === "string").slice(0, 4).map((o) => o.slice(0, 40));
    return options.length ? { name, kind: "choice", options } : null;
  }
  return null;
}

function controlsOf(v: unknown): Control[] {
  if (!Array.isArray(v)) return [];
  const out: Control[] = [];
  for (const raw of v.slice(0, MAX_CONTROLS)) {
    const c = raw as Record<string, unknown>;
    const dimension = dimensionOf(c?.dimension);
    const clamp = (n: unknown) => Math.max(0, Math.min(1, Number(n) || 0));
    if (dimension) out.push({ dimension, position: clamp(c.position), strength: clamp(c.strength) });
  }
  return out;
}

// ---------------------------------------------------------------------------- ops

function continueStory(req: NextRequest, body: Record<string, unknown>, sim: boolean) {
  const prefix = str(body.prefix, MAX_PREFIX);
  const leads = leadsOf(body.leads);
  const controls = controlsOf(body.controls);
  const resolved = sim ? null : resolveProvider();
  const enc = new TextEncoder();

  async function* source(): AsyncGenerator<string> {
    if (!resolved) {
      // Offline: ~250 words at ~600 words/s, so the scrubber and buffer logic can be felt without a key.
      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, i === 0 ? 120 : 16));
        if (req.signal.aborted) return;
        const chunk = simulatedWords(leads, controls, 10);
        yield (prefix || i ? " " : "") + chunk;
      }
      return;
    }
    const { system, user } = continuationRequest(prefix, leads, controls);
    yield* trimmedContinuation(prefix, streamChat(resolved, { system, user, temperature: 0.9, maxTokens: 2000, signal: req.signal }));
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const chunk of source()) controller.enqueue(enc.encode(chunk));
      } catch (e) {
        if (!req.signal.aborted) controller.enqueue(enc.encode(`\u0000${e instanceof Error ? e.message : String(e)}`));
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-steer-provider": resolved ? `${resolved.provider.label} · ${resolved.model}` : "offline simulator",
    },
  });
}

async function attention(req: NextRequest, text: string, sim: boolean): Promise<Box[]> {
  const words = wordsOf(text);
  if (words.length < 4) return [];
  const resolved = sim ? null : resolveProvider();
  if (!resolved) {
    // Offline: the last few words of the last two complete sentences.
    const sentences = sentencesOf(words).filter(([a, b]) => b - a >= 3).slice(-2);
    return sentences.map(([, b]) => ({ keyword: b - 1, before: 2, after: 1 }));
  }
  const boxes: Box[] = [];
  const deltas = streamChat(resolved, { system: ATTENTION_SYSTEM, user: tailOf(text, 8000), temperature: 0.3, maxTokens: 1000, signal: req.signal });
  for await (const line of linesOf(deltas)) {
    const box = boxFromLine(line, words);
    if (box && !boxes.some((b) => b.keyword === box.keyword)) boxes.push(box);
    if (boxes.length >= 3) break;
  }
  return boxes;
}

async function dimensions(req: NextRequest, body: Record<string, unknown>, sim: boolean): Promise<Dimension[]> {
  const text = str(body.text, MAX_PREFIX);
  const taken = Array.isArray(body.taken) ? body.taken.filter((t): t is string => typeof t === "string") : [];
  const free = freeAxes(taken);
  const resolved = sim ? null : resolveProvider();
  if (!resolved || !free.length) {
    // Offline: generic axes, with capitalised mid-sentence words standing in for characters.
    const names = [...new Set((text.match(/(?<=[a-z,;] )[A-Z][a-z]{2,}/g) ?? []))].slice(0, 3);
    const focus = free.find((d) => d.name === "focus");
    const picked: Dimension[] = focus && names.length ? [{ name: "focus", kind: "choice", options: [...names, "narrator"].slice(0, 4) }] : [];
    return completeMenu(picked, free);
  }
  const size = Math.min(MENU_SIZE, free.filter((d) => d.kind === "scale" || d.options.length).length) || 1;
  const picked: Dimension[] = [];
  const deltas = streamChat(resolved, {
    system: DIMENSION_SYSTEM,
    user: dimensionUserMessage(text, leadsOf(body.leads), free, size),
    temperature: 0.3,
    maxTokens: 1500,
    signal: req.signal,
  });
  for await (const line of linesOf(deltas)) {
    const d = dimensionFromLine(line, free);
    if (d && !picked.some((p) => p.name === d.name)) picked.push(d);
    if (picked.length >= size) break;
  }
  return completeMenu(picked, free, size);
}

async function realize(req: NextRequest, body: Record<string, unknown>, sim: boolean): Promise<Realization[]> {
  const sentences = Array.isArray(body.sentences) ? body.sentences.filter((s): s is string => typeof s === "string").slice(0, 12).map((s) => s.slice(0, 600)) : [];
  const controls = controlsOf(body.controls);
  if (!sentences.length || !controls.length) return [];
  const resolved = sim ? null : resolveProvider();
  if (!resolved) {
    // Offline: a sentence realises a control when it contains the control's value word.
    return controls.flatMap((c, control) => {
      const word = (c.dimension.kind === "choice" ? c.dimension.options : [c.dimension.low, c.dimension.high]).map((w) => w.toLowerCase());
      const sentence = sentences.findIndex((s) => word.some((w) => s.toLowerCase().includes(w)));
      return sentence === -1 ? [] : [{ control, sentence, confidence: 0.8 }];
    });
  }
  const reply = await completeChat(resolved, {
    system: REALIZE_SYSTEM,
    user: realizeUserMessage(str(body.context, 8000), sentences, controls),
    temperature: 0,
    maxTokens: 1200,
    signal: req.signal,
  });
  return parseRealizations(reply, sentences.length, controls.length);
}
