"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Upload, Film, ImageIcon, Trash2, Wand2, Loader2, Square, Copy, Check } from "lucide-react";
import { Markdown } from "@/components/chat/markdown";
import { cn } from "@/lib/cn";

type MediaItem = {
  id: string;
  name: string;
  kind: "image" | "video";
  mime: string;
  size: number;
  created: number;
  breakdown?: string;
  focus?: string;
  analyzed?: number;
  status?: "idle" | "running" | "done" | "error";
  error?: string;
};

const fmtSize = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

export function MediaLab({ token }: { token: string }) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState("");
  const [live, setLive] = useState<{ id: string; text: string; steps: string[] } | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const auth = { authorization: `Bearer ${token}` };
  const src = (id: string) => `/api/media?file=${id}&t=${encodeURIComponent(token)}`;

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/media", { headers: auth });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `list ${r.status}`);
      setItems(d.items);
      setSelId((s) => s ?? d.items[0]?.id ?? null);
    } catch (e) {
      setError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const upload = async (files: FileList | File[]) => {
    setUploading(true);
    setError(null);
    let last: string | null = null;
    for (const f of Array.from(files)) {
      const fd = new FormData();
      fd.append("file", f);
      try {
        const r = await fetch("/api/media", { method: "POST", headers: auth, body: fd });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `upload ${r.status}`);
        last = d.item.id;
      } catch (e) {
        setError(`${f.name}: ${(e as Error).message}`);
      }
    }
    setUploading(false);
    await load();
    if (last) setSelId(last);
  };

  const analyze = async (id: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setLive({ id, text: "", steps: [] });
    setError(null);
    try {
      const r = await fetch("/api/media/analyze", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ id, focus }),
        signal: ac.signal,
      });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error ?? `analyze ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.type === "text") setLive((l) => (l ? { ...l, text: l.text + ev.text } : l));
          else if (ev.type === "step") setLive((l) => (l ? { ...l, steps: [...l.steps, ev.tool] } : l));
          else if (ev.type === "error") setError(ev.message);
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setLive(null);
      await load();
    }
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this file and its breakdown?")) return;
    await fetch(`/api/media?id=${id}`, { method: "DELETE", headers: auth });
    if (selId === id) setSelId(null);
    await load();
  };

  const sel = items.find((i) => i.id === selId) ?? null;
  const running = live && sel && live.id === sel.id;
  const text = running ? live.text : sel?.breakdown ?? "";

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      {/* Left: drop zone + file list */}
      <div className="space-y-3">
        <div
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) void upload(e.dataTransfer.files); }}
          onClick={() => fileRef.current?.click()}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-5 text-center text-sm transition-colors",
            drag ? "border-fuchsia-400 bg-fuchsia-400/5" : "border-[hsl(var(--border-default))] hover:border-[hsl(var(--fg-dim))]",
          )}
        >
          {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5 text-[hsl(var(--fg-dim))]" />}
          <span>{uploading ? "Uploading…" : "Drop images or videos, or click"}</span>
          <span className="text-[11px] text-[hsl(var(--fg-dim))]">png jpg gif webp · mp4 mov webm mkv</span>
          <input ref={fileRef} type="file" multiple accept="image/*,video/*" hidden
            onChange={(e) => { if (e.target.files?.length) void upload(e.target.files); e.target.value = ""; }} />
        </div>

        <ul className="dense max-h-[60vh] space-y-1 overflow-y-auto">
          {items.length === 0 && <li className="px-1 text-sm text-[hsl(var(--fg-dim))]">Nothing here yet.</li>}
          {items.map((i) => (
            <li key={i.id}>
              <button
                onClick={() => setSelId(i.id)}
                className={cn(
                  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm",
                  i.id === selId ? "bg-[hsl(var(--bg-page))] text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-page)/0.6)]",
                )}
              >
                {i.kind === "video" ? <Film className="h-3.5 w-3.5 shrink-0" /> : <ImageIcon className="h-3.5 w-3.5 shrink-0" />}
                <span className="flex-1 truncate">{i.name}</span>
                {(i.status === "running" || live?.id === i.id) && <Loader2 className="h-3 w-3 animate-spin" />}
                {i.status === "done" && live?.id !== i.id && <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--status-ok))]" />}
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* Right: preview + breakdown */}
      <div className="min-w-0 space-y-4">
        {error && <p className="text-sm text-red-400">{error}</p>}
        {!sel && <p className="text-sm text-[hsl(var(--fg-dim))]">Upload something to break it down.</p>}
        {sel && (
          <>
            <div className="overflow-hidden rounded-lg border border-[hsl(var(--border-default))] bg-black/40">
              {sel.kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={src(sel.id)} alt={sel.name} className="mx-auto max-h-[45vh] object-contain" />
              ) : (
                <video src={src(sel.id)} controls className="mx-auto max-h-[45vh]" />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                placeholder="Optional: what should I focus on? (e.g. the font, the camera moves)"
                className="min-w-[220px] flex-1 rounded border border-[hsl(var(--border-default))] bg-transparent px-3 py-2 text-sm outline-none placeholder:text-[hsl(var(--fg-dim))]"
              />
              {running ? (
                <button onClick={() => abortRef.current?.abort()}
                  className="flex items-center gap-1.5 rounded border border-[hsl(var(--border-default))] px-3 py-2 text-sm">
                  <Square className="h-3.5 w-3.5" /> Stop
                </button>
              ) : (
                <button onClick={() => void analyze(sel.id)} disabled={!!live}
                  className="flex items-center gap-1.5 rounded bg-fuchsia-500/90 px-3 py-2 text-sm font-medium text-white hover:bg-fuchsia-500 disabled:opacity-50">
                  <Wand2 className="h-3.5 w-3.5" /> {sel.breakdown ? "Break it down again" : "Break it down"}
                </button>
              )}
              <button onClick={() => void remove(sel.id)} title="Delete"
                className="rounded border border-[hsl(var(--border-default))] p-2 text-[hsl(var(--fg-dim))] hover:text-red-400">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <p className="font-mono text-[11px] text-[hsl(var(--fg-dim))]">
              {sel.kind} · {fmtSize(sel.size)}
              {sel.analyzed ? ` · analyzed ${new Date(sel.analyzed).toLocaleString()}` : ""}
            </p>

            {running && (
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px] text-[hsl(var(--fg-dim))]">
                <Loader2 className="h-3 w-3 animate-spin" />
                {live.steps.length === 0 ? "starting…" : live.steps.map((s, n) => <span key={n} className="rounded bg-[hsl(var(--bg-page))] px-1.5">{s}</span>)}
              </div>
            )}

            {text && (
              <div className="relative rounded-lg border border-[hsl(var(--border-default))] p-4">
                <button
                  onClick={() => { void navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
                  className="absolute right-2 top-2 rounded p-1.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]" title="Copy">
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
                <Markdown text={text} onLink={(u) => window.open(u, "_blank")} />
              </div>
            )}
            {!text && !running && sel.status === "error" && <p className="text-sm text-red-400">Last run failed: {sel.error}</p>}
          </>
        )}
      </div>
    </div>
  );
}
