"use client";
/**
 * Dark Horse Editor: the classic editing layout.
 *   ┌ Source | Effect Controls ┬ Program ──────────────────────┐
 *   ├ Project | Effects ┬tools┬ Timeline ───────────────┬ dB ┤
 * Panels keep fixed homes (no floating docks in v1); splitters resize, ` maximizes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FolderOpen, Keyboard, Save } from "lucide-react";
import type { Project } from "@/lib/editor/model";
import { activeSequence } from "@/lib/editor/model";
import * as C from "@/lib/editor/commands";
import { lookup } from "@/lib/editor/keymap";
import { EditorStore, type JobView, type PanelId, useEd } from "./store";
import { Player, previewHash } from "./player";
import { type Ctx, api, runAction } from "./actions";
import { Panel, TextBtn, cx } from "./ui";
import { ProgramMonitor, SourceMonitor } from "./monitors";
import { EffectControls } from "./effect-controls";
import { EffectsPanel, ProjectBin } from "./bin";
import { Timeline } from "./timeline";
import { Meters, ToolStrip } from "./tools-meters";
import { ExportDialog, HelpOverlay, ProjectsDialog, StatusBar, lastExport, startExport } from "./dialogs";

const LAST_PROJECT = "darkhorse.editor.project.v1";
const LAYOUT = "darkhorse.editor.layout.v1";
type Layout = { topFrac: number; leftFrac: number; binW: number };
const DEFAULT_LAYOUT: Layout = { topFrac: 0.5, leftFrac: 0.5, binW: 300 };

function readLayout(): Layout {
  try { return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem(LAYOUT) ?? "{}") }; } catch { return DEFAULT_LAYOUT; }
}

async function loadInitial(token: string): Promise<Project> {
  const last = localStorage.getItem(LAST_PROJECT);
  if (last) {
    const r = await api(token, `/api/editor/projects/${encodeURIComponent(last)}`);
    if (r.ok) return (await r.json()).project as Project;
  }
  const l = await api(token, "/api/editor/projects");
  const list = l.ok ? ((await l.json()).projects as { id: string; modified: number }[]) : [];
  if (list.length) {
    const newest = [...list].sort((a, b) => b.modified - a.modified)[0];
    const r = await api(token, `/api/editor/projects/${encodeURIComponent(newest.id)}`);
    if (r.ok) return (await r.json()).project as Project;
  }
  const r = await api(token, "/api/editor/projects", { method: "POST", body: JSON.stringify({ name: "untitled" }) });
  if (!r.ok) throw new Error("Couldn't create a project.");
  return (await r.json()).project as Project;
}

export function EditorApp({ token }: { token: string }) {
  const [store, setStore] = useState<EditorStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let dead = false;
    loadInitial(token).then((p) => { if (!dead) { localStorage.setItem(LAST_PROJECT, p.id); setStore(new EditorStore(p)); } })
      .catch((e: Error) => { if (!dead) setError(e.message); });
    return () => { dead = true; };
  }, [token]);
  if (error) return <div className="p-6 text-sm text-[hsl(var(--status-err))]">Editor couldn&apos;t start: {error}</div>;
  if (!store) return <div className="p-6 font-[family-name:var(--font-display)] text-lg text-[hsl(var(--fg-dim))]">loading editor…</div>;
  return <Editor key={store.state.project.id} store={store} token={token} onSwitch={(p) => { localStorage.setItem(LAST_PROJECT, p.id); setStore(new EditorStore(p)); }} />;
}

function Splitter({ dir, onDrag }: { dir: "x" | "y"; onDrag: (dx: number, dy: number) => void }) {
  const last = useRef<{ x: number; y: number } | null>(null);
  return (
    <div role="separator" aria-orientation={dir === "x" ? "vertical" : "horizontal"}
      className={cx("shrink-0 rounded-full hover:bg-[hsl(var(--accent-base)/0.4)]", dir === "x" ? "w-1 cursor-col-resize" : "h-1 cursor-row-resize")}
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); last.current = { x: e.clientX, y: e.clientY }; }}
      onPointerMove={(e) => { const l = last.current; if (!l) return; onDrag(e.clientX - l.x, e.clientY - l.y); last.current = { x: e.clientX, y: e.clientY }; }}
      onPointerUp={() => { last.current = null; }} />
  );
}

function Editor({ store: s, token, onSwitch }: { store: EditorStore; token: string; onSwitch: (p: Project) => void }) {
  const player = useMemo(() => new Player(s, token), [s, token]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const hover = useRef<PanelId | null>(null);
  const kHeld = useRef(false);
  const [layout, setLayout] = useState<Layout>(DEFAULT_LAYOUT);
  const project = useEd(s, (x) => x.project);
  const dirty = useEd(s, (x) => x.dirty);
  const workspace = useEd(s, (x) => x.workspace);
  const maximized = useEd(s, (x) => x.maximized);
  const topLeftTab = useEd(s, (x) => x.topLeftTab);
  const bottomLeftTab = useEd(s, (x) => x.bottomLeftTab);
  const exportOpen = useEd(s, (x) => x.exportOpen);
  const helpOpen = useEd(s, (x) => x.helpOpen);
  const projectsOpen = useEd(s, (x) => x.projectsOpen);

  // fill exactly the viewport below the top bar and any banner (their height varies)
  const [topPx, setTopPx] = useState(48);
  useEffect(() => {
    const m = () => { const el = rootRef.current; if (el) setTopPx(Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY))); };
    m();
    const id = setInterval(m, 1000);
    window.addEventListener("resize", m);
    return () => { clearInterval(id); window.removeEventListener("resize", m); };
  }, []);
  useEffect(() => { setLayout(readLayout()); const r = () => setLayout(DEFAULT_LAYOUT); window.addEventListener("dh-editor-layout-reset", r); return () => window.removeEventListener("dh-editor-layout-reset", r); }, []);
  useEffect(() => { localStorage.setItem(LAYOUT, JSON.stringify(layout)); }, [layout]);
  useEffect(() => { player.start(); return () => player.dispose(); }, [player]);

  // ---------- save / autosave ----------
  const saving = useRef(false);
  const save = useCallback(async (autosave = false) => {
    if (saving.current) return;
    saving.current = true;
    try {
      const st = s.state;
      const p = structuredClone(st.project);
      const seq = activeSequence(p);
      seq.playhead = st.playhead;
      const r = await api(token, `/api/editor/projects/${p.id}`, { method: "PUT", body: JSON.stringify({ project: p, autosave }) });
      if (!r.ok) { s.say(`Save failed (${r.status}).`, "error"); return; }
      if (s.state.project === st.project) s.set({ dirty: false, savedAt: Date.now() });
      if (!autosave) s.say("Saved.");
    } catch (e) { s.say(`Save failed: ${(e as Error).message}`, "error"); }
    finally { saving.current = false; }
  }, [s, token]);
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => void save(true), 1500);
    return () => clearTimeout(t);
  }, [dirty, project, save]);
  useEffect(() => {
    const flush = () => { if (s.state.dirty) { const p = structuredClone(s.state.project); activeSequence(p).playhead = s.state.playhead; void fetch(`/api/editor/projects/${p.id}`, { method: "PUT", keepalive: true, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ project: p, autosave: true }) }); } };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [s, token]);
  // the playhead isn't an undo step, but it should survive a reload
  useEffect(() => {
    let last = s.state.playhead;
    const id = setInterval(() => { if (s.state.playhead !== last && !s.state.rate) { last = s.state.playhead; s.set({ dirty: true }); } }, 3000);
    return () => clearInterval(id);
  }, [s]);

  // ---------- jobs + media status ----------
  useEffect(() => {
    let dead = false, t: ReturnType<typeof setTimeout>;
    const prevDone = new Set<string>();
    const poll = async () => {
      try {
        const r = await api(token, "/api/editor/jobs");
        if (r.ok) {
          const jobs = (await r.json()).jobs as JobView[];
          s.set({ jobs });
          const newlyDone = jobs.filter((j) => j.status === "done" && !prevDone.has(j.id));
          const first = prevDone.size === 0;
          for (const j of jobs) if (j.status === "done") prevDone.add(j.id);
          if (first || newlyDone.some((j) => j.kind === "proxy" || j.kind === "thumbs" || j.kind === "peaks")) {
            const m = await api(token, "/api/editor/media");
            if (m.ok) {
              const recs = (await m.json()).media as Project["media"];
              for (const rec of recs) {
                const cur = s.state.project.media.find((x) => x.id === rec.id);
                if (cur && (cur.proxyStatus !== rec.proxyStatus || cur.thumbs !== rec.thumbs || cur.peaks !== rec.peaks)) {
                  s.quiet(C.updateMedia(rec.id, { proxyStatus: rec.proxyStatus, thumbs: rec.thumbs, peaks: rec.peaks }));
                }
              }
            }
          }
          if (!first) for (const j of newlyDone) if (j.kind === "export") s.say(`Export finished: ${j.output}`);
          for (const j of jobs) if (j.status === "error" && j.kind === "export" && !prevDone.has(`e${j.id}`)) { prevDone.add(`e${j.id}`); if (!first) s.say(`Export failed: ${j.error ?? "see the jobs list"}`, "error"); }
          // newest finished preview whose edit still matches
          const pv = jobs.find((j) => j.kind === "preview" && j.status === "done" && j.range && j.hash === previewHash(s.state.project, j.range[0], j.range[1]));
          player.setPreview(pv ? `/api/editor/jobs/${pv.id}?file=1&t=${encodeURIComponent(token)}` : null, pv?.range?.[0], pv?.range?.[1], pv?.hash);
          const busy = jobs.some((j) => j.status === "running" || j.status === "queued");
          if (!dead) t = setTimeout(poll, busy ? 1000 : 4000);
          return;
        }
      } catch { /* console restarting */ }
      if (!dead) t = setTimeout(poll, 4000);
    };
    void poll();
    return () => { dead = true; clearTimeout(t); };
  }, [s, token, player]);

  // ---------- context for actions ----------
  const ctx: Ctx = useMemo(() => ({
    store: s, player, token,
    hoverPanel: () => hover.current,
    kHeld: () => kHeld.current,
    save,
    openImport: () => { s.set({ bottomLeftTab: "project" }); setTimeout(() => window.dispatchEvent(new Event("dh-editor-import")), 0); },
    queueExport: () => void startExport(ctxRef.current!, { ...lastExport(), fileName: s.state.project.name }),
    focusBinSearch: () => { s.set({ bottomLeftTab: "project", focus: "bin" }); setTimeout(() => searchRef.current?.focus(), 0); },
    newProject: () => {
      const name = window.prompt("Name for the new project:", "untitled");
      if (name === null) return;
      void save().then(() => api(token, "/api/editor/projects", { method: "POST", body: JSON.stringify({ name }) })).then((r) => r.json()).then((j) => j.project && onSwitch(j.project));
    },
  }), [s, player, token, save, onSwitch]);
  const ctxRef = useRef<Ctx | null>(null);
  ctxRef.current = ctx;

  // ---------- keyboard ----------
  useEffect(() => {
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) && !(el instanceof HTMLInputElement && el.type === "range");
    };
    const down = (e: KeyboardEvent) => {
      if (e.isComposing || typing(e.target)) return;
      if (!rootRef.current?.isConnected) return;
      // never take Ctrl+1..9 (page jumps) or browser-reserved combos
      if ((e.ctrlKey || e.metaKey) && /^[1-9wtn]$/i.test(e.key) && !e.altKey) return;
      if (e.key.toLowerCase() === "k" && !e.ctrlKey && !e.altKey) kHeld.current = true;
      const b = lookup(e);
      if (!b) return;
      const ok = runAction(ctx, b.action);
      if (ok) { e.preventDefault(); e.stopPropagation(); }
    };
    const up = (e: KeyboardEvent) => { if (e.key.toLowerCase() === "k") kHeld.current = false; };
    const blur = () => { kHeld.current = false; };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", down, true); window.removeEventListener("keyup", up, true); window.removeEventListener("blur", blur); };
  }, [ctx]);

  const trackHover = (e: React.PointerEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-panel]");
    hover.current = (el?.dataset.panel as PanelId | undefined) ?? null;
  };
  const totalH = () => rootRef.current?.clientHeight ?? 800;
  const totalW = () => rootRef.current?.clientWidth ?? 1200;

  const topLeft = (
    <Panel store={s} id={topLeftTab === "controls" ? "controls" : "source"} active={topLeftTab}
      tabs={[{ id: "source", label: "Source", panel: "source" }, { id: "controls", label: "Effect Controls", panel: "controls" }]}
      onTab={(t) => s.set({ topLeftTab: t as "source" | "controls" })} className="h-full">
      {topLeftTab === "source" ? <SourceMonitor ctx={ctx} /> : <EffectControls ctx={ctx} />}
    </Panel>
  );
  const program = (
    <Panel store={s} id="program" tabs={[{ id: "program", label: `Program: ${activeSequence(project).name}` }]} className="h-full">
      <ProgramMonitor ctx={ctx} player={player} />
    </Panel>
  );
  const bottomLeft = (
    <Panel store={s} id={bottomLeftTab === "effects" ? "effects" : "bin"} active={bottomLeftTab}
      tabs={[{ id: "project", label: `Project: ${project.name}`, panel: "bin" }, { id: "effects", label: "Effects", panel: "effects" }]}
      onTab={(t) => s.set({ bottomLeftTab: t as "project" | "effects" })} className="h-full">
      {bottomLeftTab === "effects" ? <EffectsPanel ctx={ctx} /> : <ProjectBin ctx={ctx} searchRef={searchRef} />}
    </Panel>
  );
  const timeline = (
    <Panel store={s} id="timeline" tabs={[{ id: "timeline", label: activeSequence(project).name }]} className="h-full min-w-0 flex-1">
      <Timeline ctx={ctx} />
    </Panel>
  );
  const maxContent = maximized === "source" || maximized === "controls" ? topLeft : maximized === "program" ? program
    : maximized === "bin" || maximized === "effects" ? bottomLeft : maximized === "timeline" ? timeline : null;

  return (
    <div ref={rootRef} data-editor className="flex min-h-[520px] flex-col gap-1 overflow-hidden p-1" style={{ height: `calc(100vh - ${topPx}px)` }} onPointerMove={trackHover}>
      {/* workspace strip */}
      <div data-no-kicker className="dense flex h-8 shrink-0 items-center gap-2 px-1">
        <h1 className="font-[family-name:var(--font-display)] text-[20px] leading-none text-[hsl(var(--accent-base))]">{"// editor"}</h1>
        <span className="max-w-[220px] truncate text-[11px] text-[hsl(var(--fg-secondary))]" title={project.name}>{project.name}</span>
        <nav aria-label="Workspaces" className="mx-auto flex items-center gap-0.5">
          {(["edit", "color", "audio"] as const).map((w) => (
            <button key={w} type="button" onClick={() => runAction(ctx, `ws:${w}`)}
              className={cx("h-7 min-h-0 rounded-[var(--radius)] px-3 font-[family-name:var(--font-display)] text-[17px] uppercase tracking-wider",
                workspace === w ? "text-[hsl(var(--accent-base))] underline decoration-2 underline-offset-[6px]" : "text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]")}>
              {w === "edit" ? "Editing" : w === "color" ? "Color" : "Audio"}
            </button>
          ))}
          <button type="button" onClick={() => s.set({ exportOpen: true })}
            className="h-7 min-h-0 rounded-[var(--radius)] px-3 font-[family-name:var(--font-display)] text-[17px] uppercase tracking-wider text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">Export</button>
        </nav>
        <TextBtn title="Projects (Ctrl+O)" onClick={() => s.set({ projectsOpen: true })}><FolderOpen className="h-3.5 w-3.5" /> Projects</TextBtn>
        <TextBtn title="Save (Ctrl+S)" onClick={() => void save()}><Save className="h-3.5 w-3.5" /> {dirty ? "Save" : "Saved"}</TextBtn>
        <TextBtn title="Export (Ctrl+M)" onClick={() => s.set({ exportOpen: true })}><Download className="h-3.5 w-3.5" /> Export</TextBtn>
        <TextBtn title="Keyboard shortcuts (?)" onClick={() => s.set({ helpOpen: true })}><Keyboard className="h-3.5 w-3.5" /></TextBtn>
      </div>

      {maxContent ? (
        <div className="flex min-h-0 flex-1">{maxContent}</div>
      ) : (<>
        {/* top row: Source / Effect Controls | Program */}
        <div className="flex min-h-[120px] gap-0" style={{ flex: `${layout.topFrac} 1 0` }}>
          <div className="min-w-[200px]" style={{ flex: `${layout.leftFrac} 1 0` }}>{topLeft}</div>
          <Splitter dir="x" onDrag={(dx) => setLayout((l) => ({ ...l, leftFrac: Math.min(0.8, Math.max(0.2, l.leftFrac + dx / totalW())) }))} />
          <div className="min-w-[200px]" style={{ flex: `${1 - layout.leftFrac} 1 0` }}>{program}</div>
        </div>
        <Splitter dir="y" onDrag={(_, dy) => setLayout((l) => ({ ...l, topFrac: Math.min(0.8, Math.max(0.2, l.topFrac + dy / totalH())) }))} />
        {/* bottom row: Project / Effects | tools | Timeline | meters */}
        <div className="flex min-h-[160px] gap-1" style={{ flex: `${1 - layout.topFrac} 1 0` }}>
          <div className="flex min-w-[180px] shrink-0" style={{ width: layout.binW }}>{bottomLeft}</div>
          <Splitter dir="x" onDrag={(dx) => setLayout((l) => ({ ...l, binW: Math.min(700, Math.max(180, l.binW + dx)) }))} />
          <ToolStrip store={s} />
          {timeline}
          <Meters store={s} player={player} />
        </div>
      </>)}
      <StatusBar ctx={ctx} />
      {exportOpen && <ExportDialog ctx={ctx} />}
      {helpOpen && <HelpOverlay ctx={ctx} />}
      {projectsOpen && (
        <ProjectsDialog ctx={ctx} onNew={() => { s.set({ projectsOpen: false }); ctx.newProject(); }}
          onOpen={(id) => { if (id === project.id) { s.set({ projectsOpen: false }); return; } void save().then(() => api(token, `/api/editor/projects/${id}`)).then((r) => r.json()).then((j) => j.project && onSwitch(j.project)); }} />
      )}
    </div>
  );
}
