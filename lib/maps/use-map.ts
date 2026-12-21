"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type Doc = { rev: number };
type Reply<D> = { map?: D; canUndo?: boolean; same?: boolean; error?: string };

/**
 * One map, kept in step with the disk. Edits show at once, then save in order; edits from
 * elsewhere (the assistant in chat, another window) appear within a few seconds.
 */
export function useMap<D extends Doc, O>(kind: string, token: string, apply: (doc: D, ops: O[]) => D) {
  const [map, setMap] = useState<D | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = useRef<D | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);

  const show = useCallback((d: D) => { shown.current = d; setMap(d); }, []);
  const call = useCallback(async (body?: unknown, query = ""): Promise<Reply<D>> => {
    const r = await fetch(`/api/maps/${kind}${query}`, {
      method: body ? "POST" : "GET", cache: "no-store",
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = (await r.json().catch(() => ({}))) as Reply<D>;
    if (!r.ok) throw new Error(j.error || "Couldn't reach the map.");
    return j;
  }, [kind, token]);

  const load = useCallback(async (force = false) => {
    if (waiting.current && !force) return;
    const rev = shown.current?.rev;
    try {
      const j = await call(undefined, rev !== undefined && !force ? `?rev=${rev}` : "");
      if (waiting.current && !force) return;
      if (j.map) { show(j.map); setCanUndo(!!j.canUndo); }
      setError((e) => (e === OFFLINE || !shown.current ? null : e));
    } catch (e) {
      setError(e instanceof TypeError ? OFFLINE : (e as Error).message);
    }
  }, [call, show]);

  useEffect(() => {
    void load();
    const tick = () => { if (document.visibilityState === "visible") void load(); };
    const t = setInterval(tick, 2500);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); };
  }, [load]);

  const send = useCallback((body: unknown) => {
    waiting.current++;
    setSaving(true);
    const run = queue.current.then(async () => {
      try {
        const j = await call(body);
        // Later edits are already on screen; the last reply has them all.
        if (waiting.current === 1 && j.map) show(j.map);
        setCanUndo(!!j.canUndo);
        setError(null);
      } catch (e) {
        setError(e instanceof TypeError ? "That change didn't save: Dark Horse isn't answering." : (e as Error).message);
        if (waiting.current === 1) { waiting.current = 0; await load(true); waiting.current = 1; }
      } finally {
        waiting.current--;
        if (!waiting.current) setSaving(false);
      }
    });
    queue.current = run;
    return run;
  }, [call, load, show]);

  const edit = useCallback((...ops: O[]) => {
    if (!shown.current) return false;
    try { show(apply(shown.current, ops)); } catch (e) { setError((e as Error).message); return false; }
    void send({ ops });
    return true;
  }, [apply, send, show]);

  const undo = useCallback(() => send({ undo: true }), [send]);
  return { map, canUndo, error, saving, edit, undo, clearError: () => setError(null) };
}

const OFFLINE = "Dark Horse isn't answering. The map will catch up when it does.";
