"use client";
import { useEffect, useState } from "react";
import { FolderOpen, Play, X } from "lucide-react";
import { activeSequence, fpsOf, sequenceEnd } from "@/lib/editor/model";
import { BINDINGS, prettyKey } from "@/lib/editor/keymap";
import { PRESETS, type PresetId } from "@/lib/editor/render-graph";
import { framesToTC } from "@/lib/editor/timecode";
import { useEd } from "./store";
import { type Ctx, api } from "./actions";
import { TextBtn, cx } from "./ui";

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={title} className={cx("flex max-h-[85vh] w-full flex-col rounded-[var(--radius)] border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-surface))] shadow-2xl", wide ? "max-w-4xl" : "max-w-lg")}>
        <header className="dense flex h-9 shrink-0 items-center border-b border-[hsl(var(--border-default))] px-3">
          <h2 className="flex-1 font-[family-name:var(--font-display)] text-[18px] uppercase tracking-wide text-[hsl(var(--accent-base))]">{"// "}{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="h-7 min-h-0 w-7 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-4 w-4" /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-3">{children}</div>
      </div>
    </div>
  );
}

const LAST = "darkhorse.editor.export.v1";
type ExportPrefs = { preset: PresetId; useInOut: boolean; folder: string };
export const lastExport = (): ExportPrefs => {
  try { return { preset: "h264-1080", useInOut: false, folder: "", ...JSON.parse(localStorage.getItem(LAST) ?? "{}") }; } catch { return { preset: "h264-1080", useInOut: false, folder: "" }; }
};

export async function startExport(ctx: Ctx, o: ExportPrefs & { fileName: string }) {
  const s = ctx.store;
  localStorage.setItem(LAST, JSON.stringify({ preset: o.preset, useInOut: o.useInOut, folder: o.folder }));
  const r = await api(ctx.token, "/api/editor/jobs", { method: "POST", body: JSON.stringify({ kind: "export", project: s.state.project, preset: o.preset, useInOut: o.useInOut, fileName: o.fileName, folder: o.folder || undefined }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { s.say(j.error ?? "Export didn't start.", "error"); return false; }
  s.say(`Exporting to ${j.job.output}`);
  return true;
}

export function ExportDialog({ ctx }: { ctx: Ctx }) {
  const s = ctx.store;
  const project = useEd(s, (x) => x.project);
  const seq = activeSequence(project);
  const [o, setO] = useState<ExportPrefs>(lastExport);
  const [name, setName] = useState(project.name);
  const inOut = seq.inPoint !== undefined && seq.outPoint !== undefined;
  const frames = o.useInOut && inOut ? seq.outPoint! - seq.inPoint! + 1 : sequenceEnd(seq);
  const sec = frames / fpsOf(seq.rate);
  const preset = PRESETS.find((p) => p.id === o.preset)!;
  const mbps: Record<PresetId, number> = { "h264-1080": 12, "h264-720": 6, match: (seq.width * seq.height) / 172800, prores: 147, wav: 1.536, aac: 0.256 };
  const est = (sec * mbps[o.preset]) / 8;
  const go = async () => { if (await startExport(ctx, { ...o, fileName: name })) s.set({ exportOpen: false }); };
  const field = "h-8 w-full rounded-[var(--radius)] border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-inset))] px-2 text-[12px] text-[hsl(var(--fg-primary))]";
  return (
    <Modal title="Export" onClose={() => s.set({ exportOpen: false })}>
      <div className="grid gap-3 text-[12px] text-[hsl(var(--fg-secondary))]">
        <label className="grid gap-1">File name<input className={field} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="grid gap-1">Location<input className={field} value={o.folder} placeholder="Default: ~/.hermes/agentic-os/editor/exports" onChange={(e) => setO({ ...o, folder: e.target.value })} /></label>
        <label className="grid gap-1">Preset
          <select className={field} value={o.preset} onChange={(e) => setO({ ...o, preset: e.target.value as PresetId })}>
            {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Range
          <select className={field} value={o.useInOut && inOut ? "io" : "all"} onChange={(e) => setO({ ...o, useInOut: e.target.value === "io" })}>
            <option value="all">Entire sequence</option>
            <option value="io" disabled={!inOut}>Sequence In to Out{inOut ? "" : " (mark In and Out first)"}</option>
          </select>
        </label>
        <p className="text-[11px] text-[hsl(var(--fg-dim))]">
          {framesToTC(frames, seq.rate)} · {preset.audioOnly ? "audio only" : `${o.preset === "h264-720" ? "1280×720" : o.preset === "h264-1080" ? "1920×1080" : `${seq.width}×${seq.height}`}`} · about {est < 1 ? "<1" : Math.round(est)} MB. Renders from the original media, not the proxies.
        </p>
        <div className="flex justify-end gap-2">
          <TextBtn onClick={() => s.set({ exportOpen: false })}>Cancel</TextBtn>
          <TextBtn primary onClick={() => void go()} disabled={!frames}>Export</TextBtn>
        </div>
      </div>
    </Modal>
  );
}

export function HelpOverlay({ ctx }: { ctx: Ctx }) {
  const s = ctx.store;
  const groups = [...new Set(BINDINGS.map((b) => b.group))];
  return (
    <Modal title="Keyboard shortcuts" wide onClose={() => s.set({ helpOpen: false })}>
      <div className="columns-1 gap-6 text-[11px] sm:columns-2 lg:columns-3">
        {groups.map((g) => (
          <div key={g} className="mb-3 break-inside-avoid">
            <h3 className="mb-1 font-[family-name:var(--font-display)] text-[16px] uppercase text-[hsl(var(--accent-base))]">{g}</h3>
            {BINDINGS.filter((b) => b.group === g).map((b) => (
              <div key={b.action} className="flex justify-between gap-2 border-b border-[hsl(var(--border-subtle))] py-0.5">
                <span className="text-[hsl(var(--fg-secondary))]">{b.label}</span>
                <span className="shrink-0 text-[hsl(var(--fg-primary))]">{b.keys.map(prettyKey).join(" / ")}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="mt-2 text-[10px] text-[hsl(var(--fg-dim))]">Keys act on the focused panel first (Source or Program for transport and marks). Typing in a text box never triggers them.</p>
    </Modal>
  );
}

export function ProjectsDialog({ ctx, onOpen, onNew }: { ctx: Ctx; onOpen: (id: string) => void; onNew: () => void }) {
  const s = ctx.store;
  const [list, setList] = useState<{ id: string; name: string; modified: number }[] | null>(null);
  useEffect(() => { void api(ctx.token, "/api/editor/projects").then((r) => r.json()).then((j) => setList(j.projects ?? [])); }, [ctx.token]);
  return (
    <Modal title="Projects" onClose={() => s.set({ projectsOpen: false })}>
      <div className="grid gap-1">
        <TextBtn primary onClick={onNew} className="mb-2 justify-self-start"><FolderOpen className="h-3.5 w-3.5" /> New project</TextBtn>
        {!list ? <p className="text-[11px] text-[hsl(var(--fg-dim))]">Loading…</p> : list.map((p) => (
          <button key={p.id} type="button" onClick={() => onOpen(p.id)}
            className={cx("flex h-8 min-h-0 items-center justify-between rounded-[var(--radius)] border px-2 text-left text-[12px]", p.id === s.state.project.id ? "border-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]" : "border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--fg-primary))]")}>
            <span className="truncate">{p.name}</span>
            <span className="text-[10px] text-[hsl(var(--fg-dim))]">{new Date(p.modified).toLocaleString()}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** Bottom status line: tool, selection, the last message, and background jobs. Keeps its right end clear for the voice dock. */
export function StatusBar({ ctx }: { ctx: Ctx }) {
  const s = ctx.store;
  const tool = useEd(s, (x) => x.tool);
  const selection = useEd(s, (x) => x.selection);
  const msg = useEd(s, (x) => x.message);
  const jobs = useEd(s, (x) => x.jobs);
  const dirty = useEd(s, (x) => x.dirty);
  const [open, setOpen] = useState(false);
  const active = jobs.filter((j) => j.status === "running" || j.status === "queued");
  const exportsDone = jobs.filter((j) => (j.kind === "export" || j.kind === "preview") && j.status !== "queued").slice(0, 8);
  const [play, setPlay] = useState<string | null>(null);
  const run = active.find((j) => j.status === "running");
  return (
    <div className="dense relative flex h-[22px] shrink-0 items-center gap-3 border-t border-[hsl(var(--border-default))] px-2 pr-[230px] text-[10px] text-[hsl(var(--fg-dim))]">
      <span>tool: <b className="font-normal text-[hsl(var(--fg-secondary))]">{tool}</b></span>
      <span>{selection.length ? `${selection.length} selected` : "nothing selected"}</span>
      <span>{dirty ? "saving…" : "saved"}</span>
      <span className={cx("min-w-0 flex-1 truncate", msg?.kind === "error" ? "text-[hsl(var(--status-err))]" : "text-[hsl(var(--fg-secondary))]")} role="status">{msg?.text ?? "Press ? for shortcuts"}</span>
      <button type="button" onClick={() => setOpen(!open)} className="h-[20px] min-h-0 truncate text-[hsl(var(--fg-secondary))] hover:text-[hsl(var(--accent-base))]">
        {run ? `${run.label} ${Math.round(run.progress * 100)}%` : active.length ? `${active.length} job(s) queued` : "jobs"}
        {active.length > 1 && run ? ` (+${active.length - 1})` : ""}
      </button>
      {open && (
        <div className="absolute bottom-[24px] right-[230px] z-50 w-[420px] rounded-[var(--radius)] border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-elevated))] p-2 shadow-xl">
          {!jobs.length && <p className="text-[11px]">No jobs yet.</p>}
          {[...active, ...exportsDone.filter((j) => !active.includes(j))].slice(0, 12).map((j) => (
            <div key={j.id} className="mb-1 grid gap-0.5 border-b border-[hsl(var(--border-subtle))] pb-1 text-[11px]">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-primary))]" title={j.output}>{j.label}</span>
                <span className={j.status === "error" ? "text-[hsl(var(--status-err))]" : j.status === "done" ? "text-[hsl(var(--status-ok))]" : ""}>{j.status === "running" ? `${Math.round(j.progress * 100)}%` : j.status}</span>
                {(j.status === "running" || j.status === "queued") && <button type="button" className="h-5 min-h-0 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--status-err))]" onClick={() => void api(ctx.token, `/api/editor/jobs/${j.id}`, { method: "DELETE" })}>cancel</button>}
                {j.status === "done" && j.output && (<>
                  <button type="button" title="Play" className="h-5 min-h-0 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--accent-base))]" onClick={() => setPlay(j.id)}><Play className="h-3 w-3" /></button>
                  <button type="button" className="h-5 min-h-0 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--accent-base))]" onClick={() => void api(ctx.token, `/api/editor/jobs/${j.id}`, { method: "POST", body: "{}" })}>reveal</button>
                </>)}
              </div>
              {j.status === "running" && <div className="h-1 rounded bg-[hsl(var(--bg-inset))]"><div className="h-1 rounded bg-[hsl(var(--accent-base))]" style={{ width: `${j.progress * 100}%` }} /></div>}
              {j.error && <span className="text-[10px] text-[hsl(var(--status-err))]">{j.error}</span>}
            </div>
          ))}
        </div>
      )}
      {play && (
        <Modal title="Rendered file" wide onClose={() => setPlay(null)}>
          <video src={`/api/editor/jobs/${play}?file=1&t=${encodeURIComponent(ctx.token)}`} controls autoPlay className="w-full bg-black" />
        </Modal>
      )}
    </div>
  );
}
