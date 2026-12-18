"use client";

/**
 * The Learning Station's 3D view: a model you can turn, take apart, cut open and
 * click into, with a narrated "how it works" walkthrough. Loaded lazily (next/dynamic)
 * the first time a model opens, so three.js never touches app startup.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box, Camera, ChevronLeft, ChevronRight, Crosshair, Download, Eye, EyeOff, Focus, Keyboard, Layers, Library, Loader2, MessageSquareQuote, Pause, Play,
  Gauge, RotateCcw, Scissors, ScanEye, SkipBack, SkipForward, Sparkles, Upload, Volume2, VolumeX, X, ZoomIn,
} from "lucide-react";
import { levelOf, pathTo, stepSeconds, tree, type Part, type Scene, type Section, type Step } from "@/lib/learn3d/scene";
import { speechBusy } from "@/components/voice/speech";
import type { Look, ModelViewer, PhotoState, Quality } from "./viewer";

const LOOK_KEY = "aos3d-look";
const QUALITY_KEY = "aos3d-quality";
const QUALITIES: Quality[] = ["auto", "high", "ultra"];
const QUALITY_LABEL: Record<Quality, string> = { auto: "Auto", high: "HD", ultra: "Ultra" };
const QUALITY_TITLE: Record<Quality, string> = {
  auto: "Quality: Auto, steps down on a slow graphics card. Click for High (Q)",
  high: "Quality: High, full detail that never steps down. Click for Ultra (Q)",
  ultra: "Quality: Ultra, supersampled for the cleanest edges; needs a strong graphics card. Click for Auto (Q)",
};
function savedQuality(): Quality {
  try { const q = localStorage.getItem(QUALITY_KEY) as Quality; return QUALITIES.includes(q) ? q : "high"; } catch { return "high"; }
}
const nextQuality = (q: Quality): Quality => QUALITIES[(QUALITIES.indexOf(q) + 1) % QUALITIES.length];
const savedLook = (): Look => {
  try { return localStorage.getItem(LOOK_KEY) === "schematic" ? "schematic" : "studio"; } catch { return "studio"; }
};

export type ModelRequest = { id?: string; scene?: unknown; nonce: number };

type ListItem = { id: string; title: string; summary?: string; parts: number; steps: number; featured?: boolean; parentModel?: string; updated?: number };

const G = "#39ff88";
const btn = "dense flex h-7 items-center gap-1 rounded border border-[#1d4d33] bg-[#0a120e] px-2 font-mono text-[11px] text-[#9fe8bf] hover:border-[#39ff88]/60 hover:text-[#39ff88] disabled:opacity-40 aria-pressed:border-[#39ff88] aria-pressed:bg-[#39ff88]/15 aria-pressed:text-[#39ff88]";
const label = "font-mono text-[10px] uppercase tracking-[0.16em] text-[#4f9b72]";

export default function ModelStation({ token, agent, request, onClose, onAsk, speak, stopSpeech, onState, voiceOn = true }: {
  token: string;
  agent: string;
  request: ModelRequest | null;
  onClose: () => void;
  /** Send a message to the chat (ask about a part, build a deeper model). */
  onAsk: (text: string) => void;
  /** Read a narration line aloud with the assistant's voice. */
  speak?: (text: string) => void;
  stopSpeech?: () => void;
  /** The chat's Voice switch: narration starts on only when replies are spoken too. */
  voiceOn?: boolean;
  /** What's on screen, so chat messages can tell the assistant (model id, selected part, step). */
  onState?: (s: { id: string; part: string | null; step: number | null } | null) => void;
}) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const host = useRef<HTMLDivElement | null>(null);
  const labels = useRef<HTMLDivElement | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const viewer = useRef<ModelViewer | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  // The drill-down stack: the system you started from, then each deeper model you opened.
  const [stack, setStack] = useState<Scene[]>([]);
  const model = stack[stack.length - 1] ?? null;
  const [extra, setExtra] = useState<Part[]>([]);
  const full = useMemo(() => (model ? { ...model, parts: [...model.parts, ...extra] } : null), [model, extra]);
  const t = useMemo(() => (full ? tree(full) : null), [full]);

  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [isolated, setIsolated] = useState<string[] | null>(null);
  const [explode, setExplode] = useState(0);
  const [xray, setXray] = useState(false);
  const [look, setLook] = useState<Look>(savedLook);
  const [quality, setQuality] = useState<Quality>(savedQuality);
  const [section, setSection] = useState<Section | null>(null);
  const [animating, setAnimating] = useState(false);
  const [time, setTime] = useState(0);
  const [step, setStep] = useState<number | null>(null);
  const [touring, setTouring] = useState(false);
  const [narrate, setNarrate] = useState(voiceOn);
  const [stepHighlight, setStepHighlight] = useState<string[]>([]);
  const [library, setLibrary] = useState<{ builtin: ListItem[]; saved: ListItem[] } | null>(null);
  // Opened without a model (the 3D button): start in the library.
  const [showLib, setShowLib] = useState(() => !request);
  const [showHelp, setShowHelp] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const [extent, setExtent] = useState<{ min: number[]; max: number[] } | null>(null);
  // Photo mode: the path-traced render. `photo` is its progress (null when off).
  const [photoOn, setPhotoOn] = useState(false);
  const [photo, setPhoto] = useState<PhotoState | null>(null);

  // ---- three.js, loaded on first open ---------------------------------------------
  useEffect(() => {
    let live = true;
    let v: ModelViewer | null = null;
    void (async () => {
      try {
        const [{ loadThree, ModelViewer: MV }] = await Promise.all([import("./viewer")]);
        const three = await loadThree();
        if (!live || !host.current || !labels.current) return;
        v = new MV(three, host.current, labels.current, {
          onSelect: (id) => setSelected(id),
          onHover: (id) => setHovered(id),
          onTime: (x) => setTime(x),
          onExtraParts: (parts) => setExtra((e) => [...e, ...parts]),
          onError: (m) => setWarnings((w) => [...w, m]),
          onPhoto: (s) => { setPhoto(s); if (!s) setPhotoOn(false); },
        }, auth);
        v.setLook(savedLook());
        v.setQuality(savedQuality());
        viewer.current = v;
        setReady(true);
      } catch (e) {
        if (live) setError(`3D isn't available here: ${(e as Error).message}`);
      }
    })();
    return () => { live = false; v?.dispose(); viewer.current = null; };
  }, [auth]);

  // ---- Loading models ---------------------------------------------------------------
  const fetchModel = useCallback(async (id: string): Promise<Scene> => {
    const r = await fetch(`/api/learn/model?id=${encodeURIComponent(id)}`, { headers: auth });
    const d = (await r.json()) as { scene?: Scene; warnings?: string[]; error?: string };
    if (!r.ok || !d.scene) throw new Error(d.error ?? `Couldn't open ${id}.`);
    if (d.warnings?.length) setWarnings(d.warnings);
    return d.scene;
  }, [auth]);

  const resetView = useCallback(() => {
    setPhotoOn(false);
    setSelected(null); setHidden(new Set()); setIsolated(null); setExplode(0); setXray(false); setSection(null);
    setAnimating(false); setStep(null); setTouring(false); setStepHighlight([]); setExtra([]);
  }, []);

  const openModel = useCallback(async (id: string, mode: "replace" | "push" | "pop-to" = "replace") => {
    setLoading(true); setError(null); setWarnings([]);
    try {
      const s = await fetchModel(id);
      resetView();
      setStack((st) => {
        if (mode === "push") return [...st, s];
        if (mode === "pop-to") { const i = st.findIndex((x) => x.id === id); return i >= 0 ? [...st.slice(0, i), s] : [s]; }
        return [s];
      });
      setShowLib(false);
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, [fetchModel, resetView]);

  // A request from the chat: an id, or a whole scene Celeste wrote (saved first, so it's validated and kept).
  const lastNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!request || request.nonce === lastNonce.current) return;
    lastNonce.current = request.nonce;
    void (async () => {
      if (request.scene) {
        setLoading(true);
        try {
          const r = await fetch("/api/learn/model", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ scene: request.scene }) });
          const d = (await r.json()) as { id?: string; error?: string; warnings?: string[] };
          if (!r.ok || !d.id) throw new Error(d.error ?? "Couldn't save that model.");
          // A closer look at the model that's open (Celeste built a part's deeper level): stack it so the breadcrumbs lead back.
          const top = stack[stack.length - 1];
          const parentModel = (request.scene as { parentModel?: unknown }).parentModel;
          const deeper = !!top && (parentModel === top.id || top.parts.some((p) => p.detail === d.id));
          await openModel(d.id, deeper ? "push" : "replace");
          if (d.warnings?.length) setWarnings(d.warnings);
        } catch (e) { setError((e as Error).message); setLoading(false); }
      } else if (request.id) {
        // A deeper model of the one that's open goes on the stack, so the breadcrumbs lead back.
        const deeper = stack.length > 0 && stack[stack.length - 1].parts.some((p) => p.detail === request.id);
        await openModel(request.id, deeper ? "push" : "replace");
      }
    })();
  }, [request, auth, openModel, stack]);

  // Build the model in the viewer whenever the top of the stack changes.
  useEffect(() => {
    const v = viewer.current;
    if (!v || !model || !ready) return;
    let live = true;
    void v.load(model).then(() => {
      if (!live) return;
      setExtent(v.extent());
      if (model.steps.length) setStep(null);
    });
    return () => { live = false; };
  }, [model, ready]);

  const loadLibrary = useCallback(async () => {
    try {
      const r = await fetch("/api/learn/model", { headers: auth });
      const d = (await r.json()) as { builtin: ListItem[]; saved: ListItem[] };
      setLibrary(d);
    } catch { setLibrary({ builtin: [], saved: [] }); }
  }, [auth]);
  useEffect(() => { if (showLib) void loadLibrary(); }, [showLib, loadLibrary]);

  // ---- Push UI state into the viewer ------------------------------------------------
  useEffect(() => { viewer.current?.setExplode(explode); }, [explode, ready]);
  useEffect(() => { viewer.current?.setXray(xray); }, [xray, ready]);
  useEffect(() => {
    viewer.current?.setLook(look);
    try { localStorage.setItem(LOOK_KEY, look); } catch { /* private mode */ }
  }, [look, ready]);
  useEffect(() => {
    viewer.current?.setQuality(quality);
    try { localStorage.setItem(QUALITY_KEY, quality); } catch { /* private mode */ }
  }, [quality, ready]);
  useEffect(() => { viewer.current?.setSection(section); }, [section, ready]);
  useEffect(() => { viewer.current?.setHidden(hidden); }, [hidden, ready]);
  useEffect(() => { viewer.current?.setIsolate(isolated); }, [isolated, ready]);
  useEffect(() => { viewer.current?.setSelected(selected); }, [selected, ready]);
  useEffect(() => { viewer.current?.setHighlight(stepHighlight); }, [stepHighlight, ready]);
  useEffect(() => { viewer.current?.setPlaying(animating); }, [animating, ready]);
  useEffect(() => { viewer.current?.setDrift(touring); }, [touring, ready]);
  useEffect(() => {
    const ids = [...new Set([...(selected ? [selected] : []), ...stepHighlight])];
    viewer.current?.setLabels(ids);
  }, [selected, stepHighlight, ready, full]);

  useEffect(() => { onState?.(model ? { id: model.id, part: selected, step } : null); }, [model, selected, step, onState]);

  // ---- Walkthrough ----------------------------------------------------------------------
  const steps = useMemo(() => model?.steps ?? [], [model]);
  /** Settings that carry over from earlier steps unless a step changes them. */
  const carried = useCallback((i: number) => {
    let ex = 0, xr = false, sec: Section | null = null;
    for (let k = 0; k <= i; k++) {
      const s = steps[k];
      if (s.explode !== undefined) ex = s.explode;
      if (s.xray !== undefined) xr = s.xray;
      if (s.section !== undefined) sec = s.section;
    }
    return { ex, xr, sec };
  }, [steps]);

  const stepStart = useRef(0);
  const explodeRef = useRef(explode);
  explodeRef.current = explode;
  const goStep = useCallback((i: number, opts: { speak?: boolean } = {}) => {
    const v = viewer.current;
    if (!v || !steps.length) return;
    const k = Math.max(0, Math.min(steps.length - 1, i));
    const s: Step = steps[k];
    const c = carried(k);
    setStep(k);
    setExplode(c.ex); setXray(c.xr); setSection(c.sec);
    setHidden(new Set(s.hide ?? []));
    setIsolated(s.isolate ?? null);
    setStepHighlight(s.highlight ?? []);
    setSelected(null);
    if (s.camera) v.setCamera(s.camera.position, s.camera.target);
    // Frame once hide/isolate have applied, and after the parts have finished flying apart or back together.
    else window.setTimeout(() => viewer.current?.frame(s.focus ?? null), Math.abs(c.ex - explodeRef.current) > 0.01 ? 650 : 60);
    const secs = stepSeconds(s);
    if (Array.isArray(s.time)) { setAnimating(false); v.playRange(s.time[0], s.time[1], secs * 0.92); }
    else if (typeof s.time === "number") { setAnimating(!!s.loop); v.setTime(s.time); }
    else setAnimating(!!s.loop);
    stepStart.current = performance.now();
    if (opts.speak !== false && narrate && speak) { stopSpeech?.(); speak(s.say); }
  }, [steps, carried, narrate, speak, stopSpeech]);

  // While touring: move on when the step's time is up and the narration has finished.
  useEffect(() => {
    if (!touring || step === null) return;
    const s = steps[step];
    if (!s) return;
    const need = stepSeconds(s) * 1000;
    const iv = window.setInterval(() => {
      if (performance.now() - stepStart.current < need) return;
      if (narrate && speechBusy()) return;
      if (step + 1 >= steps.length) { setTouring(false); window.clearInterval(iv); return; }
      goStep(step + 1);
    }, 250);
    return () => window.clearInterval(iv);
  }, [touring, step, steps, narrate, goStep]);

  const [stepProgress, setStepProgress] = useState(0);
  useEffect(() => {
    if (step === null || !steps[step]) { setStepProgress(0); return; }
    const need = stepSeconds(steps[step]) * 1000;
    const iv = window.setInterval(() => setStepProgress(Math.min(1, (performance.now() - stepStart.current) / need)), 200);
    return () => window.clearInterval(iv);
  }, [step, steps]);

  // ---- Photo mode -------------------------------------------------------------------------
  const photoFocusRef = useRef<string[] | null>(null);
  photoFocusRef.current = selected ? [selected] : stepHighlight.length ? stepHighlight : null;
  const stopSpeechRef = useRef(stopSpeech);
  stopSpeechRef.current = stopSpeech;
  useEffect(() => {
    const v = viewer.current;
    if (!v || !ready) return;
    if (photoOn) {
      // A photo is a still: stop the motion and the walkthrough. The path tracer can't cut, so the section comes off.
      setAnimating(false); setTouring(false); stopSpeechRef.current?.(); setSection(null);
      void v.setPhoto(true, photoFocusRef.current);
    } else void v.setPhoto(false);
  }, [photoOn, ready]);
  const savePhoto = () => {
    const url = viewer.current?.photoImage();
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = `${model?.id ?? "model"}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`;
    document.body.appendChild(a); a.click(); a.remove();
  };

  const startTour = () => {
    setPhotoOn(false); setTouring(true); goStep(step === null || step >= steps.length - 1 ? 0 : step); };
  const stopTour = () => { setTouring(false); stopSpeech?.(); };

  // ---- Part actions ----------------------------------------------------------------------
  const part = selected && t ? t.byId.get(selected) ?? null : null;
  const select = useCallback((id: string | null) => { setSelected(id); if (id) setStepHighlight([]); }, []);
  const toggleHide = (id: string) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const isolate = (id: string) => { setIsolated((cur) => (cur?.length === 1 && cur[0] === id ? null : [id])); window.setTimeout(() => viewer.current?.frame([id]), 60); };

  const [catalog, setCatalog] = useState<Set<string> | null>(null);
  useEffect(() => { if (library) setCatalog(new Set([...library.builtin, ...library.saved].map((m) => m.id))); }, [library]);
  useEffect(() => { if (!library) void loadLibrary(); }, [library, loadLibrary]);

  const drill = (p: Part) => {
    if (!p.detail) return;
    if (catalog && !catalog.has(p.detail)) {
      onAsk(`Build a deeper 3D model of the ${p.name} from the "${model?.title}" model, as a model3d block with id "${p.detail}" and parentModel "${model?.id}". Go one level down: its parts and sub-parts, what each does, what it's made of, and a short walkthrough.`);
      return;
    }
    void openModel(p.detail, "push");
  };
  const upTo = (i: number) => { if (i < stack.length - 1) { resetView(); setStack((s) => s.slice(0, i + 1)); } };

  // GLB import
  const fileInput = useRef<HTMLInputElement | null>(null);
  const importFile = async (f: File) => {
    setLoading(true); setError(null);
    try {
      const r = await fetch(`/api/learn/model/file/${encodeURIComponent(f.name)}?title=${encodeURIComponent(f.name.replace(/\.glb$/i, ""))}`, { method: "POST", headers: auth, body: f });
      const d = (await r.json()) as { id?: string; error?: string };
      if (!r.ok || !d.id) throw new Error(d.error ?? "Import failed.");
      await openModel(d.id, "replace");
    } catch (e) { setError((e as Error).message); setLoading(false); }
  };

  // ---- Keyboard ----------------------------------------------------------------------
  const onKey = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || e.ctrlKey || e.metaKey || e.altKey) return;
    const v = viewer.current;
    if (!v) return;
    const k = e.key;
    let used = true;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    if (arrows[k]) { const [dx, dy] = arrows[k]; if (e.shiftKey) v.pan(dx * 0.05, dy * 0.05); else v.orbit(dx * 8, dy * 6); }
    else if (k === "+" || k === "=") v.zoom(0.85);
    else if (k === "-" || k === "_") v.zoom(1.18);
    else if (k === "f" || k === "F") v.frame(selected ? [selected] : null);
    else if (k === "r" || k === "R") v.home();
    else if (k === "e" || k === "E") setExplode((x) => (x > 0.5 ? 0 : 1));
    else if (k === "[") setExplode((x) => Math.max(0, +(x - 0.1).toFixed(2)));
    else if (k === "]") setExplode((x) => Math.min(1, +(x + 0.1).toFixed(2)));
    else if (k === "x" || k === "X") setXray((x) => !x);
    else if (k === "m" || k === "M") setLook((l) => (l === "studio" ? "schematic" : "studio"));
    else if (k === "q" || k === "Q") setQuality(nextQuality);
    else if (k === "o" || k === "O") setPhotoOn((p) => !p);
    else if ((k === "s" || k === "S") && !photoOn) setSection((s) => (!s ? { axis: "z", offset: 0 } : s.axis === "z" ? { axis: "x", offset: 0 } : s.axis === "x" ? { axis: "y", offset: midY(extent) } : null));
    else if (k === "a" || k === "A") setAnimating((a) => !a);
    else if (k === " ") { if (!steps.length) setAnimating((a) => !a); else if (touring) stopTour(); else startTour(); }
    else if (k === "n" || k === "N" || k === "PageDown") goStep(step === null ? 0 : step + 1);
    else if (k === "p" || k === "P" || k === "PageUp") goStep(step === null ? 0 : step - 1);
    else if ((k === "h" || k === "H") && selected) toggleHide(selected);
    else if ((k === "i" || k === "I") && selected) isolate(selected);
    else if (k === "u" || k === "U") { setHidden(new Set()); setIsolated(null); }
    else if (k === "Enter" && part?.detail) drill(part);
    else if (k === "Backspace") { if (part?.parent) select(part.parent); else if (stack.length > 1) upTo(stack.length - 2); }
    else if (k === "Escape") { if (photoOn) setPhotoOn(false); else if (showHelp) setShowHelp(false); else if (showLib) setShowLib(false); else if (selected) select(null); else if (isolated) setIsolated(null); else used = false; }
    else if (k === "l" || k === "L") setShowLib((s) => !s);
    else if (k === "v" || k === "V") setNarrate((n) => !n);
    else if (k === "?") setShowHelp((s) => !s);
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); }
  };

  const cur = step !== null ? steps[step] : null;
  const crumbs = part && t ? pathTo(t, part.id) : [];
  const cycle = model?.cycle;

  return (
    <section ref={root} tabIndex={0} onKeyDown={onKey} aria-label="3D model view"
      className="dense relative flex h-full min-h-0 flex-col bg-[#060a08] font-mono text-[#cfe9da] outline-none focus-visible:ring-1 focus-visible:ring-[#39ff88]/60">
      <style>{`
        .aos3d-label{position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;font:11px/1.2 ui-monospace,Menlo,Consolas,monospace;color:${G};
          background:rgba(4,10,7,.82);border:1px solid rgba(57,255,136,.45);padding:2px 6px;border-radius:3px;text-shadow:0 0 6px rgba(57,255,136,.45)}
        .aos3d-label::after{content:"";position:absolute;left:50%;top:100%;width:1px;height:14px;background:rgba(57,255,136,.55)}
        .aos3d-scan{background:repeating-linear-gradient(0deg,rgba(57,255,136,.025) 0 1px,transparent 1px 3px)}
      `}</style>

      {/* Header: breadcrumbs through models, then through the part tree */}
      <div className="dense flex min-h-9 flex-wrap items-center gap-1 border-b border-[#163a27] px-2 py-1 text-[11px]">
        <Box className="h-3.5 w-3.5 shrink-0 text-[#39ff88]" />
        <nav aria-label="Model path" className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
          {stack.length === 0 && <span className="text-[#4f9b72]">3D models</span>}
          {stack.map((s, i) => (
            <span key={`${s.id}-${i}`} className="flex items-center gap-0.5">
              {i > 0 && <ChevronRight className="h-3 w-3 text-[#2f6b4a]" />}
              <button type="button" onClick={() => { upTo(i); select(null); }} aria-current={i === stack.length - 1 && !part ? "page" : undefined}
                className={`rounded px-1 ${i === stack.length - 1 && !part ? "text-[#39ff88]" : "text-[#7cc79d] hover:text-[#39ff88]"}`}>{s.title}</button>
            </span>
          ))}
          {crumbs.map((id, i) => (
            <span key={id} className="flex items-center gap-0.5">
              <ChevronRight className="h-3 w-3 text-[#2f6b4a]" />
              <button type="button" onClick={() => select(id)} aria-current={i === crumbs.length - 1 ? "page" : undefined}
                className={`rounded px-1 ${i === crumbs.length - 1 ? "text-[#39ff88]" : "text-[#7cc79d] hover:text-[#39ff88]"}`}>{t!.byId.get(id)!.name}</button>
            </span>
          ))}
        </nav>
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#39ff88]" />}
        <button type="button" className={btn} onClick={() => setShowLib((s) => !s)} aria-pressed={showLib} title="Model library (L)"><Library className="h-3.5 w-3.5" /> Library</button>
        <button type="button" className={btn} onClick={() => setSidebar((s) => !s)} aria-pressed={sidebar} title="Parts and details"><Layers className="h-3.5 w-3.5" /></button>
        <button type="button" className={btn} onClick={() => setShowHelp((s) => !s)} aria-pressed={showHelp} title="Keyboard shortcuts (?)"><Keyboard className="h-3.5 w-3.5" /></button>
        <button type="button" className={btn} onClick={onClose} title="Back to the browser" aria-label="Close the 3D view"><X className="h-3.5 w-3.5" /></button>
      </div>

      {/* Tools */}
      <div className="dense flex flex-wrap items-center gap-1.5 border-b border-[#163a27] px-2 py-1">
        <label className="flex items-center gap-1.5 text-[11px] text-[#7cc79d]" title="Exploded view (E, [ and ])">
          <Layers className="h-3.5 w-3.5" /> Explode
          <input type="range" min={0} max={1} step={0.01} value={explode} onChange={(e) => setExplode(Number(e.target.value))} aria-label="Exploded view amount" className="h-1 w-24 accent-[#39ff88]" />
        </label>
        <button type="button" className={btn} aria-pressed={xray} onClick={() => setXray((x) => !x)} title="X-ray: see through everything (X)"><ScanEye className="h-3.5 w-3.5" /> X-ray</button>
        <button type="button" className={btn} aria-pressed={look === "studio"} onClick={() => setLook((l) => (l === "studio" ? "schematic" : "studio"))}
          title={look === "studio" ? "Studio look: real metals, shadows and glow. Switch to the flat schematic (M)" : "Schematic look. Switch to real metals, shadows and glow (M)"}>
          <Sparkles className="h-3.5 w-3.5" /> {look === "studio" ? "Studio" : "Schematic"}
        </button>
        <button type="button" className={btn} aria-label={QUALITY_TITLE[quality]} onClick={() => setQuality(nextQuality)} title={QUALITY_TITLE[quality]}>
          <Gauge className="h-3.5 w-3.5" /> {QUALITY_LABEL[quality]}
        </button>
        <button type="button" className={btn} aria-pressed={photoOn} onClick={() => setPhotoOn((p) => !p)} disabled={!model}
          title={photoOn ? "Back to the live view (O or Esc)" : "Photo mode: render this view with real bouncing light, reflections and focus blur (O)"}>
          <Camera className="h-3.5 w-3.5" /> Photo
        </button>
        <div className="flex items-center gap-1" role="group" aria-label="Section plane">
          <button type="button" className={btn} aria-pressed={!!section} disabled={photoOn} onClick={() => setSection((s) => (s ? null : { axis: "z", offset: 0 }))} title={photoOn ? "Cuts aren't available in photo mode" : "Cut the model open (S)"}><Scissors className="h-3.5 w-3.5" /> Cut</button>
          {section && (
            <>
              {(["x", "y", "z"] as const).map((a) => (
                <button key={a} type="button" className={btn} aria-pressed={section.axis === a} onClick={() => setSection({ axis: a, offset: a === "y" ? midY(extent) : 0, flip: section.flip })}>{a.toUpperCase()}</button>
              ))}
              <input type="range" aria-label="Cut position" className="h-1 w-20 accent-[#39ff88]" step={0.01}
                min={extent ? extent.min[axisIdx(section.axis)] : -10} max={extent ? extent.max[axisIdx(section.axis)] : 10}
                value={section.offset} onChange={(e) => setSection({ ...section, offset: Number(e.target.value) })} />
              <button type="button" className={btn} aria-pressed={!!section.flip} onClick={() => setSection({ ...section, flip: !section.flip })} title="Keep the other half">Flip</button>
            </>
          )}
        </div>
        {(hidden.size > 0 || isolated) && <button type="button" className={btn} onClick={() => { setHidden(new Set()); setIsolated(null); }} title="Show everything (U)"><Eye className="h-3.5 w-3.5" /> Show all</button>}
        <button type="button" className={btn} onClick={() => { const v = viewer.current; if (!v) return; v.home(); }} title="Reset the view (R)"><RotateCcw className="h-3.5 w-3.5" /></button>
        {cycle && (
          <div className="flex min-w-[180px] flex-1 items-center gap-1.5" title="The motion cycle (A to play)">
            <button type="button" className={btn} aria-pressed={animating} onClick={() => setAnimating((a) => !a)} aria-label={animating ? "Pause the motion" : "Play the motion"}>
              {animating ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <input type="range" min={0} max={1} step={0.001} value={time} aria-label="Cycle position" className="h-1 min-w-0 flex-1 accent-[#39ff88]"
              onChange={(e) => { setAnimating(false); viewer.current?.setTime(Number(e.target.value)); }} />
            <span className="w-20 shrink-0 text-right text-[10px] text-[#4f9b72]">{Math.round(time * (cycle.scale ?? 100))}{cycle.scale === 720 || cycle.scale === 360 ? "°" : ""} {cycle.label ?? ""}</span>
          </div>
        )}
      </div>

      <div className="relative flex min-h-0 flex-1">
        {/* Canvas */}
        <div className="relative min-w-0 flex-1">
          <div ref={host} className="absolute inset-0" />
          <div ref={labels} className="pointer-events-none absolute inset-0 overflow-hidden" />
          <div className="aos3d-scan pointer-events-none absolute inset-0" />
          {hovered && !photoOn && t?.byId.get(hovered) && hovered !== selected && (
            <p className="pointer-events-none absolute left-2 top-2 rounded border border-[#1d4d33] bg-[#060a08]/85 px-1.5 py-0.5 text-[11px] text-[#9fe8bf]">{t.byId.get(hovered)!.name}</p>
          )}
          {/* The reel-style caption and stat callout for the current step */}
          {cur && (
            <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-col items-start gap-2">
              {cur.stat && (
                <div className="flex items-end gap-2">
                  <span className="border-b-2 border-[#39ff88] pb-0.5 text-3xl font-bold leading-none text-white [text-shadow:0_0_14px_rgba(57,255,136,.5)]">{cur.stat.value}<span className="ml-0.5 text-lg text-[#39ff88]">{cur.stat.unit}</span></span>
                  {cur.stat.label && <span className="max-w-[22ch] pb-1 text-[11px] leading-tight text-[#9fe8bf]">{cur.stat.label}</span>}
                </div>
              )}
              <p className="max-w-[60ch] rounded border border-[#1d4d33] bg-[#050806]/85 px-2.5 py-1.5 text-[12px] leading-relaxed text-[#d8f5e6]">
                <span className="mr-1.5 text-[#39ff88]">{String(step! + 1).padStart(2, "0")}/{String(steps.length).padStart(2, "0")} {cur.title}:</span>{cur.say}
              </p>
            </div>
          )}
          {photoOn && (
            <div className="absolute left-2 top-2 z-10 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-1.5 rounded border border-[#1d4d33] bg-[#050806]/85 px-2 py-1 text-[11px] text-[#9fe8bf]" role="status" aria-live="polite">
              <Camera className="h-3.5 w-3.5 text-[#39ff88]" />
              {!photo || photo.compiling ? (
                <span className="flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Preparing light paths… (the first time takes about half a minute and may pause the window briefly)</span>
              ) : (
                <>
                  <span className="whitespace-nowrap" title={`${photo.samples} of ${photo.max} light samples per pixel`}>{photo.samples >= photo.max ? "Photo ready" : "Rendering"}</span>
                  <span className="relative h-1 w-16 overflow-hidden rounded bg-[#163a27]" aria-hidden>
                    <span className="absolute inset-y-0 left-0 bg-[#39ff88]" style={{ width: `${Math.min(100, (photo.samples / photo.max) * 100)}%` }} />
                  </span>
                </>
              )}
              <button type="button" className={`${btn} ml-1`} onClick={savePhoto} disabled={!photo || photo.compiling || photo.samples < 8} title="Save the photo as a PNG"><Download className="h-3.5 w-3.5" /> Save</button>
              <button type="button" className={btn} onClick={() => setPhotoOn(false)} aria-label="Leave photo mode (Esc)"><X className="h-3.5 w-3.5" /></button>
            </div>
          )}
          {!model && !loading && !error && !showLib && (
            <p className="absolute inset-0 m-auto h-fit max-w-xs text-center text-xs text-[#4f9b72]">Pick a model from the Library, or ask {agent} to show you how something works in 3D.</p>
          )}
          {error && (
            <div role="alert" className="absolute inset-x-3 top-3 rounded border border-red-500/50 bg-[#1a0806]/90 px-3 py-2 text-xs text-red-200">
              {error} <button type="button" onClick={() => setError(null)} className="ml-2 underline">dismiss</button>
            </div>
          )}
          {warnings.length > 0 && !error && (
            <details className="absolute right-2 top-2 max-w-xs rounded border border-amber-500/40 bg-[#120d04]/90 px-2 py-1 text-[11px] text-amber-200">
              <summary className="cursor-pointer">{warnings.length} note{warnings.length === 1 ? "" : "s"} on this model</summary>
              <ul className="mt-1 list-disc pl-4">{warnings.slice(0, 12).map((w, i) => <li key={i}>{w}</li>)}</ul>
            </details>
          )}
          {!ready && !error && <p className="absolute inset-0 m-auto flex h-fit items-center justify-center gap-2 text-xs text-[#4f9b72]"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Starting 3D…</p>}

          {showLib && (
            <div className="absolute inset-0 z-10 overflow-y-auto bg-[#060a08]/95 p-3">
              <div className="mb-2 flex items-center gap-2">
                <p className={`${label} flex-1`}>Model library</p>
                <input ref={fileInput} type="file" accept=".glb,model/gltf-binary" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ""; }} />
                <button type="button" className={btn} onClick={() => fileInput.current?.click()} title="Import a .glb file (split into named parts in Blender for the best results)"><Upload className="h-3.5 w-3.5" /> Import GLB</button>
                <button type="button" className={btn} onClick={() => setShowLib(false)} aria-label="Close the library"><X className="h-3.5 w-3.5" /></button>
              </div>
              {!library ? <p className="text-xs text-[#4f9b72]"><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />Loading…</p> : (
                <>
                  <ModelList items={library.builtin.filter((m) => m.featured)} onOpen={(id) => void openModel(id)} heading="Built-in" />
                  <ModelList items={library.builtin.filter((m) => !m.featured)} onOpen={(id) => void openModel(id)} heading="Closer looks (drill-down levels)" />
                  <ModelList items={library.saved} onOpen={(id) => void openModel(id)} heading={`Made with ${agent} and imported`} empty={`Ask ${agent} "show me how a jet engine works in 3D" and the model lands here.`} />
                </>
              )}
            </div>
          )}

          {showHelp && (
            <div className="absolute inset-0 z-10 overflow-y-auto bg-[#060a08]/95 p-3 text-[11px]" role="dialog" aria-label="Keyboard shortcuts">
              <div className="mb-2 flex items-center"><p className={`${label} flex-1`}>Keys (click the model first)</p><button type="button" className={btn} onClick={() => setShowHelp(false)} aria-label="Close"><X className="h-3.5 w-3.5" /></button></div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                {[["← → ↑ ↓", "Orbit (Shift: pan)"], ["O", "Photo mode (real light bounces, focus blur)"], ["+ / −", "Zoom"], ["Mouse", "Left drag orbit, right drag pan, wheel zoom, click a part"], ["Space", "Play / pause the walkthrough"], ["N / P", "Next / previous step"], ["A", "Play / pause the motion"], ["E, [ ]", "Explode toggle, less / more"], ["X", "X-ray"], ["M", "Studio / schematic look"], ["Q", "Quality: Auto, HD, Ultra"], ["S", "Cut: Z, X, Y, off"], ["F", "Frame the selection"], ["R", "Reset view"], ["H / I / U", "Hide, isolate, show all"], ["Enter", "Open the deeper model"], ["Backspace", "Up a level"], ["V", "Narration on / off"], ["L", "Library"], ["Esc", "Clear selection"]].map(([k, d]) => (
                  <Fragment key={k}><dt className="text-[#39ff88]">{k}</dt><dd className="text-[#9fe8bf]">{d}</dd></Fragment>
                ))}
              </dl>
            </div>
          )}
        </div>

        {/* Parts tree and detail */}
        {sidebar && t && (
          <aside className="flex w-64 shrink-0 flex-col border-l border-[#163a27] bg-[#070c09] max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-20" aria-label="Parts">
            {part ? (
              <PartDetail part={part} level={levelOf(t, part.id)} t={t} agent={agent} hidden={hidden.has(part.id)} isolated={isolated?.[0] === part.id}
                deeperKnown={!part.detail || !catalog || catalog.has(part.detail)}
                onSelect={select} onFocus={() => viewer.current?.frame([part.id])} onHide={() => toggleHide(part.id)} onIsolate={() => isolate(part.id)}
                onDrill={() => drill(part)} onAsk={() => onAsk(`In the 3D model "${model?.title}", tell me about the ${part.name}: what it does, how it connects to the parts around it, and anything surprising about how it's made.`)} />
            ) : model ? (
              <div className="border-b border-[#163a27] p-2.5 text-[11px]">
                <p className="text-[13px] text-[#39ff88]">{model.title}</p>
                {model.summary && <p className="mt-1 leading-relaxed text-[#9fe8bf]">{model.summary}</p>}
                <p className="mt-1 text-[10px] text-[#4f9b72]">{model.parts.length + extra.length} parts{model.units ? ` · ${model.units}` : ""}. Click a part, or use the list.</p>
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              <p className={`${label} px-1 pb-1`}>Parts</p>
              <ul role="tree" aria-label="Part hierarchy" className="text-[11px]">
                {t.roots.map((id) => <TreeRow key={id} id={id} t={t} depth={0} selected={selected} hidden={hidden} onSelect={select} onHide={toggleHide} />)}
              </ul>
            </div>
          </aside>
        )}
      </div>

      {/* Walkthrough */}
      {steps.length > 0 && (
        <div className="dense flex flex-wrap items-center gap-1.5 border-t border-[#163a27] px-2 py-1.5">
          <span className={label}>How it works</span>
          <button type="button" className={btn} onClick={() => goStep(step === null ? 0 : step - 1)} disabled={step === 0} aria-label="Previous step (P)"><SkipBack className="h-3.5 w-3.5" /></button>
          <button type="button" className={btn} aria-pressed={touring} onClick={() => (touring ? stopTour() : startTour())} aria-label={touring ? "Pause the walkthrough (Space)" : "Play the walkthrough (Space)"}>
            {touring ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />} {touring ? "Pause" : step === null ? "Play" : "Resume"}
          </button>
          <button type="button" className={btn} onClick={() => goStep(step === null ? 0 : step + 1)} disabled={step === steps.length - 1} aria-label="Next step (N)"><SkipForward className="h-3.5 w-3.5" /></button>
          <div className="relative min-w-[120px] flex-1">
            <input type="range" min={0} max={steps.length - 1} step={1} value={step ?? 0} aria-label="Walkthrough step" aria-valuetext={cur ? `${(step ?? 0) + 1}: ${cur.title}` : "Not started"}
              onChange={(e) => goStep(Number(e.target.value))} className="h-1 w-full accent-[#39ff88]" />
            {step !== null && <div className="pointer-events-none mt-0.5 h-px bg-[#39ff88]/70" style={{ width: `${((step + stepProgress) / steps.length) * 100}%` }} />}
          </div>
          <select aria-label="Jump to step" value={step ?? ""} onChange={(e) => goStep(Number(e.target.value))}
            className="h-7 max-w-[11rem] rounded border border-[#1d4d33] bg-[#0a120e] px-1 text-[11px] text-[#9fe8bf]">
            <option value="" disabled>Steps</option>
            {steps.map((s, i) => <option key={i} value={i}>{i + 1}. {s.title}</option>)}
          </select>
          <button type="button" className={btn} aria-pressed={narrate} onClick={() => { setNarrate((n) => !n); if (narrate) stopSpeech?.(); }}
            title={narrate ? `${agent} reads each step aloud (V)` : "Narration off (V)"} aria-label={narrate ? "Turn narration off" : "Turn narration on"}>
            {narrate ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
          </button>
        </div>
      )}
    </section>
  );
}

const axisIdx = (a: "x" | "y" | "z") => (a === "x" ? 0 : a === "y" ? 1 : 2);
const midY = (e: { min: number[]; max: number[] } | null) => (e ? +((e.min[1] + e.max[1]) / 2).toFixed(2) : 0);

function ModelList({ items, onOpen, heading, empty }: { items: ListItem[]; onOpen: (id: string) => void; heading: string; empty?: string }) {
  if (!items.length && !empty) return null;
  return (
    <div className="mb-3">
      <p className={`${label} mb-1`}>{heading}</p>
      {!items.length && <p className="text-[11px] text-[#4f9b72]">{empty}</p>}
      <ul className="grid gap-1.5 sm:grid-cols-2">
        {items.map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => onOpen(m.id)} className="w-full rounded border border-[#1d4d33] bg-[#0a120e] p-2 text-left hover:border-[#39ff88]/60">
              <span className="block text-[12px] text-[#39ff88]">{m.title}</span>
              {m.summary && <span className="mt-0.5 line-clamp-2 block text-[11px] leading-snug text-[#9fe8bf]">{m.summary}</span>}
              <span className="mt-1 block text-[10px] text-[#4f9b72]">{m.parts} parts · {m.steps} steps{m.parentModel ? ` · inside ${m.parentModel}` : ""}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TreeRow({ id, t, depth, selected, hidden, onSelect, onHide }: {
  id: string; t: ReturnType<typeof tree>; depth: number; selected: string | null; hidden: Set<string>;
  onSelect: (id: string) => void; onHide: (id: string) => void;
}) {
  const p = t.byId.get(id)!;
  const kids = t.children.get(id) ?? [];
  const inSel = !!selected && pathTo(t, selected).includes(id);
  const [open, setOpen] = useState(depth < 1);
  useEffect(() => { if (inSel && selected !== id) setOpen(true); }, [inSel, selected, id]);
  const on = selected === id;
  return (
    <li role="treeitem" aria-expanded={kids.length ? open : undefined} aria-selected={on}>
      <div className={`group flex items-center gap-0.5 rounded pr-1 ${on ? "bg-[#39ff88]/15 text-[#39ff88]" : "text-[#9fe8bf] hover:bg-[#39ff88]/5"}`} style={{ paddingLeft: depth * 10 }}>
        {kids.length ? (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-label={open ? `Collapse ${p.name}` : `Expand ${p.name}`} className="dense grid h-5 w-4 place-items-center text-[#4f9b72]">
            <ChevronRight className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`} />
          </button>
        ) : <span className="w-4" />}
        <button type="button" onClick={() => onSelect(id)} className={`dense min-w-0 flex-1 truncate py-0.5 text-left ${hidden.has(id) ? "opacity-40 line-through" : ""}`} title={p.function ?? p.name}>
          {p.name}{p.detail && <span className="ml-1 text-[#39ff88]" title="Has a deeper model">›</span>}
        </button>
        <button type="button" onClick={() => onHide(id)} aria-label={hidden.has(id) ? `Show ${p.name}` : `Hide ${p.name}`} className="dense grid h-5 w-5 place-items-center text-[#4f9b72] opacity-0 hover:text-[#39ff88] focus:opacity-100 group-hover:opacity-100">
          {hidden.has(id) ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
        </button>
      </div>
      {open && kids.length > 0 && (
        <ul role="group">{kids.map((c) => <TreeRow key={c} id={c} t={t} depth={depth + 1} selected={selected} hidden={hidden} onSelect={onSelect} onHide={onHide} />)}</ul>
      )}
    </li>
  );
}

function PartDetail({ part, level, t, agent, hidden, isolated, deeperKnown, onSelect, onFocus, onHide, onIsolate, onDrill, onAsk }: {
  part: Part; level: string; t: ReturnType<typeof tree>; agent: string; hidden: boolean; isolated: boolean; deeperKnown: boolean;
  onSelect: (id: string | null) => void; onFocus: () => void; onHide: () => void; onIsolate: () => void; onDrill: () => void; onAsk: () => void;
}) {
  const kids = t.children.get(part.id) ?? [];
  return (
    <div className="max-h-[55%] overflow-y-auto border-b border-[#163a27] p-2.5 text-[11px]" aria-live="polite">
      <div className="flex items-start gap-1">
        <p className="min-w-0 flex-1 text-[13px] leading-snug text-[#39ff88]">{part.name}</p>
        <button type="button" onClick={() => onSelect(null)} aria-label="Clear selection" className="dense text-[#4f9b72] hover:text-[#39ff88]"><X className="h-3.5 w-3.5" /></button>
      </div>
      <p className="mt-0.5 text-[10px] uppercase tracking-[0.14em] text-[#4f9b72]">{level}{kids.length ? ` · ${kids.length} inside` : ""}</p>
      {part.function && <><p className={`${label} mt-2`}>Function</p><p className="leading-relaxed text-[#d8f5e6]">{part.function}</p></>}
      {part.material && <><p className={`${label} mt-2`}>Material</p><p className="leading-relaxed text-[#d8f5e6]">{part.material}</p></>}
      {part.connects && part.connects.length > 0 && (
        <>
          <p className={`${label} mt-2`}>Connects to</p>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {part.connects.map((c) => t.byId.has(c)
              ? <button key={c} type="button" onClick={() => onSelect(c)} className="dense rounded border border-[#1d4d33] px-1.5 py-0.5 text-[#9fe8bf] hover:border-[#39ff88]/60 hover:text-[#39ff88]">{t.byId.get(c)!.name}</button>
              : <span key={c} className="rounded border border-[#163a27] px-1.5 py-0.5 text-[#7cc79d]">{c}</span>)}
          </div>
        </>
      )}
      {part.description && <p className="mt-2 leading-relaxed text-[#9fe8bf]">{part.description}</p>}
      {part.specs && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
          {Object.entries(part.specs).map(([k, v]) => <Fragment key={k}><dt className="text-[#4f9b72]">{k}</dt><dd className="text-[#d8f5e6]">{v}</dd></Fragment>)}
        </dl>
      )}
      <div className="dense mt-2.5 flex flex-wrap gap-1">
        <button type="button" className={btn} onClick={onFocus} title="Frame it (F)"><Crosshair className="h-3.5 w-3.5" /> Focus</button>
        <button type="button" className={btn} aria-pressed={isolated} onClick={onIsolate} title="Show only this (I)"><Focus className="h-3.5 w-3.5" /> Isolate</button>
        <button type="button" className={btn} aria-pressed={hidden} onClick={onHide} title="Hide (H)">{hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />} {hidden ? "Hidden" : "Hide"}</button>
        {part.parent && <button type="button" className={btn} onClick={() => onSelect(part.parent!)} title="Up a level (Backspace)"><ChevronLeft className="h-3.5 w-3.5" /> Up</button>}
        {part.detail && (
          <button type="button" className={`${btn} border-[#39ff88]/60 text-[#39ff88]`} onClick={onDrill} title={deeperKnown ? "Open the deeper model (Enter)" : `${agent} builds the deeper model`}>
            <ZoomIn className="h-3.5 w-3.5" /> {deeperKnown ? "Go deeper" : `Ask ${agent} to build it`}
          </button>
        )}
        <button type="button" className={btn} onClick={onAsk} title={`Ask ${agent} about this part`}><MessageSquareQuote className="h-3.5 w-3.5" /> Ask {agent}</button>
      </div>
    </div>
  );
}
