"use client";
import { useEffect, useRef, useState } from "react";
import { FilePlus2, FolderInput, LayoutGrid, List, Layers, Search, Sparkles } from "lucide-react";
import type { EffectType, MediaRef, TransitionType } from "@/lib/editor/model";
import { activeSequence, findItem, fpsOf, mediaLengthIn } from "@/lib/editor/model";
import * as C from "@/lib/editor/commands";
import { EFFECTS } from "@/lib/editor/effects";
import { framesToTC } from "@/lib/editor/timecode";
import { useEd } from "./store";
import { type Ctx, api } from "./actions";
import { IconBtn, cx } from "./ui";

export async function importFiles(ctx: Ctx, files: File[]) {
  const s = ctx.store;
  for (const f of files) {
    s.say(`Importing ${f.name}…`);
    const fd = new FormData();
    fd.append("file", f);
    const r = await fetch("/api/editor/media", { method: "POST", body: fd, headers: { authorization: `Bearer ${ctx.token}` } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { s.say(`${f.name}: ${j.error ?? "import failed"}`, "error"); continue; }
    s.run(C.addMedia(j.media as MediaRef));
    s.say(`Imported ${f.name}. Building its proxy in the background.`);
  }
}

export async function importPath(ctx: Ctx, path: string) {
  const s = ctx.store;
  const r = await api(ctx.token, "/api/editor/media", { method: "POST", body: JSON.stringify({ path }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return s.say(j.error ?? "Couldn't register that file.", "error");
  s.run(C.addMedia(j.media as MediaRef));
  s.say(`Added ${j.media.name}${j.media.proxyStatus === "ready" ? "" : ". Building its proxy in the background."}`);
}

function Thumb({ ctx, m, wide }: { ctx: Ctx; m: MediaRef; wide?: boolean }) {
  const [k, setK] = useState(0);
  const n = m.thumbs ?? 0;
  if (!n) return <div className={cx("flex items-center justify-center bg-black text-[9px] text-[hsl(var(--fg-dim))]", wide ? "aspect-video w-full" : "h-[27px] w-12")}>{m.hasVideo ? "…" : "♪"}</div>;
  const src = `/api/editor/media/${m.id}?kind=thumbs&t=${encodeURIComponent(ctx.token)}&n=${n}`;
  return (
    <div className={cx("relative overflow-hidden bg-black", wide ? "aspect-video w-full" : "h-[27px] w-12")}
      onPointerMove={(e) => { if (!wide) return; const r = e.currentTarget.getBoundingClientRect(); setK(Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n))); }}
      onPointerLeave={() => setK(0)}>
      {/* sprite strip: one frame per slot, hover to scrub */}
      <div className="absolute inset-0" style={{ backgroundImage: `url("${src}")`, backgroundSize: `${n * 100}% 100%`, backgroundPosition: `${n > 1 ? (k / (n - 1)) * 100 : 0}% 0` }} />
    </div>
  );
}

export function ProjectBin({ ctx, searchRef }: { ctx: Ctx; searchRef: React.RefObject<HTMLInputElement | null> }) {
  const s = ctx.store;
  const project = useEd(s, (x) => x.project);
  const jobs = useEd(s, (x) => x.jobs);
  const q = useEd(s, (x) => x.binQuery);
  const sourceId = useEd(s, (x) => x.sourceId);
  const [grid, setGrid] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const seq = activeSequence(project);
  useEffect(() => {
    const on = (e: Event) => setReveal((e as CustomEvent<string>).detail);
    const imp = () => fileRef.current?.click();
    window.addEventListener("dh-editor-reveal", on);
    window.addEventListener("dh-editor-import", imp);
    return () => { window.removeEventListener("dh-editor-reveal", on); window.removeEventListener("dh-editor-import", imp); };
  }, []);
  const items = project.media.filter((m) => !q || m.name.toLowerCase().includes(q.toLowerCase()));
  const open = (m: MediaRef) => s.set({ sourceId: m.id, sourceFrame: m.srcIn ?? 0, sourceRate: 0, topLeftTab: "source", focus: "source" });
  const status = (m: MediaRef) => {
    if (!m.hasVideo) return "audio";
    const j = jobs.find((x) => x.kind === "proxy" && x.mediaId === m.id && (x.status === "running" || x.status === "queued"));
    if (j) return j.status === "running" ? `proxy ${Math.round(j.progress * 100)}%` : "proxy queued";
    return m.proxyStatus === "ready" ? "proxy ✓" : m.proxyStatus === "error" ? "proxy failed" : "proxy…";
  };
  const drag = (m: MediaRef) => (e: React.DragEvent) => {
    e.dataTransfer.setData("application/x-dh-source", JSON.stringify({ mediaId: m.id, video: true, audio: true }));
    e.dataTransfer.effectAllowed = "copy";
  };
  return (
    <div className="flex h-full min-h-0 flex-col"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void importFiles(ctx, [...e.dataTransfer.files]); } }}>
      <div className="dense flex h-8 shrink-0 items-center gap-1 border-b border-[hsl(var(--border-default))] px-1.5">
        <div className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded-[var(--radius)] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset))] px-1.5">
          <Search className="h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))]" />
          <input ref={searchRef} value={q} onChange={(e) => s.set({ binQuery: e.target.value })} placeholder="Find (Ctrl+F)" aria-label="Find in project"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-[hsl(var(--fg-primary))] outline-none placeholder:text-[hsl(var(--fg-dim))]" />
        </div>
        <IconBtn title="List view" active={!grid} onClick={() => setGrid(false)}><List className="h-3.5 w-3.5" /></IconBtn>
        <IconBtn title="Icon view (hover to scrub)" active={grid} onClick={() => setGrid(true)}><LayoutGrid className="h-3.5 w-3.5" /></IconBtn>
        <IconBtn title="Import files (Ctrl+I)" onClick={() => fileRef.current?.click()}><FilePlus2 className="h-3.5 w-3.5" /></IconBtn>
        <IconBtn title="Add a file by path (no copy, best for big files)" onClick={() => { const p = window.prompt("Full path of a video or audio file on this PC:"); if (p) void importPath(ctx, p.trim()); }}><FolderInput className="h-3.5 w-3.5" /></IconBtn>
        <IconBtn title="New adjustment layer at the playhead (5 s)" onClick={() => { const id = s.run(C.addAdjustmentLayer(s.state.playhead, Math.round(fpsOf(seq.rate) * 5))); if (id) s.set({ selection: [id] }); }}><Layers className="h-3.5 w-3.5" /></IconBtn>
        <input ref={fileRef} type="file" multiple accept="video/*,audio/*,.mkv,.mxf,.mts" className="hidden" aria-label="Import media"
          onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ""; if (fs.length) void importFiles(ctx, fs); }} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto" onClick={() => setMenu(null)}>
        {!items.length && (
          <p className="p-3 text-[11px] leading-relaxed text-[hsl(var(--fg-dim))]">
            {project.media.length ? "Nothing matches." : "Drop video or audio files here, press Ctrl+I, or add a file by path. Dark Horse builds a small proxy of each clip so scrubbing stays instant."}
          </p>
        )}
        {grid ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2 p-2">
            {items.map((m) => (
              <button key={m.id} type="button" draggable onDragStart={drag(m)} onDoubleClick={() => open(m)} onClick={() => s.set({ sourceId: m.id })}
                onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, id: m.id }); }}
                className={cx("flex min-h-0 flex-col gap-1 rounded-[var(--radius)] border p-1 text-left", sourceId === m.id || reveal === m.id ? "border-[hsl(var(--accent-base))]" : "border-[hsl(var(--border-default))]")}>
                <Thumb ctx={ctx} m={m} wide />
                <span className="truncate text-[10px] text-[hsl(var(--fg-primary))]">{m.name}</span>
                <span className="text-[9px] text-[hsl(var(--fg-dim))]">{framesToTC(mediaLengthIn(seq, m), seq.rate)}</span>
              </button>
            ))}
          </div>
        ) : items.length > 0 && (
          <table className="w-full table-fixed text-[11px]">
            <thead className="sticky top-0 bg-[hsl(var(--bg-surface))] text-left text-[10px] text-[hsl(var(--fg-dim))]">
              <tr><th className="w-[52px] px-1 font-normal" /><th className="px-1 font-normal">Name</th><th className="w-[84px] px-1 font-normal">Duration</th><th className="w-[64px] px-1 font-normal">Proxy</th></tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id} draggable onDragStart={drag(m)} onDoubleClick={() => open(m)} onClick={() => s.set({ sourceId: m.id })}
                  onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, id: m.id }); }}
                  className={cx("cursor-default border-b border-[hsl(var(--border-subtle))] hover:bg-[hsl(var(--bg-elevated))]", (sourceId === m.id || reveal === m.id) && "bg-[hsl(var(--accent-dim))]")}>
                  <td className="px-1 py-0.5"><Thumb ctx={ctx} m={m} /></td>
                  <td className="truncate px-1 text-[hsl(var(--fg-primary))]" title={`${m.name}\n${m.hasVideo ? `${m.width}×${m.height} · ${Math.round((m.rate.num / m.rate.den) * 100) / 100} fps` : "audio"}\n${m.path}`}>{m.name}</td>
                  <td className="px-1 font-[family-name:var(--font-display)] text-[14px] text-[hsl(var(--fg-secondary))]">{framesToTC(mediaLengthIn(seq, m), seq.rate)}</td>
                  <td className={cx("truncate px-1 text-[10px]", m.proxyStatus === "error" ? "text-[hsl(var(--status-err))]" : "text-[hsl(var(--fg-dim))]")}>{status(m)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {menu && (
        <div className="dense fixed z-50 min-w-[170px] rounded-[var(--radius)] border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-elevated))] py-1 text-[11px] shadow-lg" style={{ left: menu.x, top: menu.y }} onPointerLeave={() => setMenu(null)}>
          {[
            ["Open in Source", () => { const m = project.media.find((x) => x.id === menu.id); if (m) open(m); }],
            ["Rebuild proxy", () => void api(ctx.token, `/api/editor/media/${menu.id}`, { method: "POST", body: "{}" }).then(() => s.say("Rebuilding proxy, thumbnails and waveform."))],
            ["Remove from project", () => { if (window.confirm("Remove this clip and every use of it from the timeline?")) s.run(C.removeMedia(menu.id)); }],
          ].map(([label, fn]) => (
            <button key={label as string} type="button" onClick={() => { setMenu(null); (fn as () => void)(); }} className="flex h-7 min-h-0 w-full items-center px-3 text-left text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--accent-dim))] hover:text-[hsl(var(--fg-primary))]">{label as string}</button>
          ))}
        </div>
      )}
    </div>
  );
}

const TRANSITIONS: { type: TransitionType; label: string; kind: "video" | "audio" }[] = [
  { type: "cross-dissolve", label: "Cross Dissolve", kind: "video" },
  { type: "dip-black", label: "Dip to Black", kind: "video" },
  { type: "audio-constant-power", label: "Constant Power (crossfade)", kind: "audio" },
];

/** Effects panel: our curated list. Drag onto a clip, or double-click to apply to the selection. */
export function EffectsPanel({ ctx }: { ctx: Ctx }) {
  const s = ctx.store;
  const [q, setQ] = useState("");
  const match = (t: string) => !q || t.toLowerCase().includes(q.toLowerCase());
  const applyEffect = (t: EffectType) => {
    const seq = activeSequence(s.state.project);
    const ids = s.state.selection.filter((id) => findItem(seq, id)?.track.kind === "video");
    if (!ids.length) return s.say("Select a video clip first, or drag the effect onto one.", "error");
    s.run(C.batch("add effect", ids.map((id) => C.addEffect(id, t))));
    s.set({ topLeftTab: "controls", controlsTab: "clip" });
  };
  const applyTransition = (t: TransitionType, kind: "video" | "audio") => {
    const seq = activeSequence(s.state.project);
    const ids = s.state.selection.filter((id) => findItem(seq, id)?.track.kind === kind);
    if (!ids.length) return s.say(`Select a ${kind} clip first, or drag the transition onto one.`, "error");
    s.run(C.batch("add transition", ids.map((id) => C.setTransition(id, "in", { type: t, duration: Math.round(fpsOf(seq.rate)), align: "center" }))));
  };
  const row = (key: string, label: string, data: object, onApply: () => void) => (
    <li key={key}>
      <button type="button" draggable onDragStart={(e) => { e.dataTransfer.setData("application/x-dh-effect", JSON.stringify(data)); e.dataTransfer.effectAllowed = "copy"; }}
        onDoubleClick={onApply} title="Drag onto a clip, or double-click to apply to the selection"
        className="flex h-6 min-h-0 w-full items-center gap-1.5 rounded-[2px] px-5 text-left text-[11px] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-elevated))] hover:text-[hsl(var(--fg-primary))]">
        <Sparkles className="h-3 w-3 text-[hsl(var(--fg-dim))]" />{label}
      </button>
    </li>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="dense flex h-8 shrink-0 items-center border-b border-[hsl(var(--border-default))] px-1.5">
        <div className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded-[var(--radius)] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset))] px-1.5">
          <Search className="h-3 w-3 text-[hsl(var(--fg-dim))]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find effect" aria-label="Find effect" className="min-w-0 flex-1 bg-transparent text-[11px] text-[hsl(var(--fg-primary))] outline-none placeholder:text-[hsl(var(--fg-dim))]" />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-1">
        <p className="px-2 pt-1 text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">Video effects</p>
        <ul>{EFFECTS.filter((e) => match(e.label)).map((e) => row(e.type, e.label, { effect: e.type }, () => applyEffect(e.type)))}</ul>
        <p className="px-2 pt-2 text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">Video transitions</p>
        <ul>{TRANSITIONS.filter((t) => t.kind === "video" && match(t.label)).map((t) => row(t.type, `${t.label}${t.type === "cross-dissolve" ? "  (default, Ctrl+D)" : ""}`, { transition: t.type }, () => applyTransition(t.type, "video")))}</ul>
        <p className="px-2 pt-2 text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">Audio transitions</p>
        <ul>{TRANSITIONS.filter((t) => t.kind === "audio" && match(t.label)).map((t) => row(t.type, `${t.label}  (default, Ctrl+Shift+D)`, { transition: t.type }, () => applyTransition(t.type, "audio")))}</ul>
      </div>
    </div>
  );
}
