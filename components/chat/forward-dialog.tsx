"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FolderKanban, Forward, Loader2, MessageSquarePlus, Search, X } from "lucide-react";
import { useRefs } from "./ref-chip";
import { StateIcon, type Row } from "./thread-list";

/** What you're forwarding: a reply, a message, or a whole thread's gist. */
export type ForwardItem = { text: string; from?: string; label: string; title?: string };

type Target = { kind: "thread" } | { kind: "project"; id: string; name: string } | { kind: "chat"; id: string; name: string };

/**
 * Forward something to where the work should happen: a new thread, one of
 * your projects, or a thread that's already going (it picks it up next, even
 * mid-turn). An optional note says what to do with it.
 */
export function ForwardDialog({ item, rows, token, agent, onClose, onDone }: {
  item: ForwardItem;
  rows: Row[];
  token: string;
  agent: string;
  onClose: () => void;
  onDone: (res: { threadId: string; queued: boolean; where: string; project?: string }) => void;
}) {
  const { projects } = useRefs();
  const [target, setTarget] = useState<Target>({ kind: "thread" });
  const [note, setNote] = useState("");
  const [title, setTitle] = useState(item.title ?? "");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const noteBox = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { noteBox.current?.focus(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);

  const needle = q.trim().toLowerCase();
  const threads = useMemo(() => rows.filter((r) => !r.project && !r.resolved && r.id !== item.from && (!needle || r.title.toLowerCase().includes(needle))).slice(0, 8), [rows, item.from, needle]);
  const projs = projects.filter((p) => !needle || p.name.toLowerCase().includes(needle)).slice(0, 6);

  const send = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/chat/forward", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          text: item.text, note: note.trim() || undefined, from: item.from,
          title: target.kind === "thread" ? title.trim() || undefined : undefined,
          target: target.kind === "thread" ? { kind: "thread" } : { kind: target.kind, id: target.id },
        }),
      });
      const d = (await r.json().catch(() => ({}))) as { thread_id?: string; queued?: boolean; error?: string };
      if (!r.ok || !d.thread_id) throw new Error(d.error ?? `forward ${r.status}`);
      onDone({
        threadId: d.thread_id, queued: !!d.queued,
        where: target.kind === "thread" ? "a new thread" : target.name,
        project: target.kind === "project" ? target.id : undefined,
      });
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const opt = (active: boolean) =>
    `flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${active ? "bg-[hsl(var(--accent-base)/0.14)] text-[hsl(var(--fg-primary))] ring-1 ring-[hsl(var(--accent-base)/0.5)]" : "text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-elevated))]"}`;

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/50 p-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Forward" className="w-full max-w-lg overflow-hidden rounded-2xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] shadow-2xl">
        <div className="flex items-center gap-2 border-b border-[hsl(var(--border-default))] px-4 py-3">
          <Forward className="h-4 w-4 text-[hsl(var(--accent-base))]" />
          <p className="flex-1 text-sm font-semibold">Forward {item.label}</p>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-4 w-4" /></button>
        </div>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto px-4 py-3">
          {item.text && (
            <blockquote className="line-clamp-4 whitespace-pre-wrap rounded-lg border-l-2 border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--bg-surface))] px-3 py-2 text-xs text-[hsl(var(--fg-secondary))]">
              {item.text.replace(/```[\s\S]*?```/g, "[…]").slice(0, 600)}
            </blockquote>
          )}

          <div>
            <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">To</p>
            <button type="button" className={opt(target.kind === "thread")} onClick={() => setTarget({ kind: "thread" })}>
              <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
              <span className="flex-1"><span className="font-medium text-[hsl(var(--fg-primary))]">A new thread</span><span className="text-[hsl(var(--fg-dim))]"> · {agent} works on it on its own and reports back to Main</span></span>
            </button>
            {target.kind === "thread" && (
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name it (optional), e.g. Draft the launch email"
                className="ml-7 mt-1.5 w-[calc(100%-1.75rem)] rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-2.5 py-1.5 text-xs outline-none focus:border-[hsl(var(--accent-base)/0.6)]" />
            )}

            {(projects.length > 0 || rows.length > 0) && (
              <div className="mt-2 flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-2">
                <Search className="h-3 w-3 text-[hsl(var(--fg-dim))]" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a project or thread" aria-label="Find a project or thread"
                  className="min-w-0 flex-1 bg-transparent py-1 text-xs outline-none placeholder:text-[hsl(var(--fg-dim))]" />
              </div>
            )}
            {projs.length > 0 && (
              <>
                <p className="mb-1 mt-2.5 px-1 text-[10px] text-[hsl(var(--fg-dim))]">Into a project</p>
                {projs.map((p) => (
                  <button key={p.id} type="button" className={opt(target.kind === "project" && target.id === p.id)} onClick={() => setTarget({ kind: "project", id: p.id, name: p.name })}>
                    <FolderKanban className="h-3.5 w-3.5 shrink-0" style={{ color: `hsl(${p.hue} 72% 58%)` }} />
                    <span className="truncate font-medium text-[hsl(var(--fg-primary))]">{p.name}</span>
                    {p.brief && <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-dim))]">{p.brief}</span>}
                  </button>
                ))}
              </>
            )}
            {threads.length > 0 && (
              <>
                <p className="mb-1 mt-2.5 px-1 text-[10px] text-[hsl(var(--fg-dim))]">To a thread that&apos;s going (it picks this up next)</p>
                {threads.map((r) => (
                  <button key={r.id} type="button" className={opt(target.kind === "chat" && target.id === r.id)} onClick={() => setTarget({ kind: "chat", id: r.id, name: `“${r.title}”` })}>
                    <StateIcon state={r.state} />
                    <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-primary))]">{r.title}</span>
                  </button>
                ))}
              </>
            )}
          </div>

          <div>
            <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-[hsl(var(--fg-dim))]">Note (optional)</p>
            <textarea ref={noteBox} value={note} onChange={(e) => setNote(e.target.value)} rows={2}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }}
              placeholder={`What should ${agent} do with it? Leave empty and it works out the next step.`}
              className="w-full resize-none rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-2.5 py-2 text-xs outline-none focus:border-[hsl(var(--accent-base)/0.6)]" />
          </div>
          {err && <p className="rounded-md bg-[hsl(var(--status-err-dim))] px-2.5 py-1.5 text-xs text-[hsl(var(--status-err))]">{err}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[hsl(var(--border-default))] px-4 py-2.5">
          <span className="mr-auto text-[10px] text-[hsl(var(--fg-dim))]">Ctrl+Enter to send</span>
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-xs text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40">Cancel</button>
          <button type="button" onClick={() => void send()} disabled={busy}
            className="flex items-center gap-1.5 rounded-md bg-[hsl(var(--accent-base))] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Forward className="h-3.5 w-3.5" />} Forward
          </button>
        </div>
      </div>
    </div>
  );
}
