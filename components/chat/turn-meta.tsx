"use client";
import { useEffect, useState } from "react";
import { metaParts, type TurnMeta } from "@/lib/turn-meta-format";

/**
 * "opus-5.5 · 912k tok · $0.68 · 4m 02s" under a finished reply. Replies on screen ask together:
 * ids are batched for a moment, then fetched in one request; answers are kept for the session.
 */
let token = "";
export function setTurnMetaToken(t: string) { token = t; }
export function turnMetaToken() { return token; }

const known = new Map<string, TurnMeta | null>();
const waiters = new Map<string, Set<(m: TurnMeta | null) => void>>();
let queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  timer = null;
  const ids = [...queued];
  queued = new Set();
  if (!ids.length || !token) return;
  fetch("/api/turn-meta", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ ids }) })
    .then((r) => (r.ok ? r.json() : { meta: {} }))
    .catch(() => ({ meta: {} }))
    .then((d: { meta?: Record<string, TurnMeta> }) => {
      for (const id of ids) {
        const m = d.meta?.[id] ?? null;
        known.set(id, m);
        waiters.get(id)?.forEach((f) => f(m));
        waiters.delete(id);
      }
    });
}

function ask(id: string, cb: (m: TurnMeta | null) => void): () => void {
  if (known.has(id)) { cb(known.get(id) ?? null); return () => {}; }
  const set = waiters.get(id) ?? new Set();
  set.add(cb);
  waiters.set(id, set);
  queued.add(id);
  if (!timer) timer = setTimeout(flush, 120);
  return () => { set.delete(cb); };
}

export function TurnMetaLine({ runId, usage }: { runId?: string; usage?: { input_tokens: number; output_tokens: number } }) {
  const [meta, setMeta] = useState<TurnMeta | null>(null);
  useEffect(() => (runId ? ask(runId, setMeta) : undefined), [runId]);
  const parts = meta ? metaParts(meta) : usage ? [`${Math.round((usage.input_tokens + usage.output_tokens) / 100) / 10}k tok`] : [];
  if (!parts.length) return null;
  return (
    <span className="turn-meta ml-auto flex items-center gap-1.5 font-mono text-[10px] tabular-nums text-[hsl(var(--fg-dim))]"
      title={meta?.cost !== null && meta ? "Model, tokens read and written (cache included), Hermes' cost estimate at list price, and run time" : "Tokens for this reply"}>
      {parts.map((p, i) => (
        <span key={i} className="flex items-center gap-1.5">{i > 0 && <span aria-hidden className="opacity-40">·</span>}{p}</span>
      ))}
    </span>
  );
}
