"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Ghost, Loader2, Maximize2, Mic, Minus, Send, Settings2, Volume2, VolumeX, X } from "lucide-react";
import { Ring, modelLabel, themeForModel } from "@/components/orb/ring";
import { makeRecognizer, type Rec } from "@/components/voice/voice-dock";
import { useVoice } from "@/components/voice/use-voice";
import { BRAIN_THEMES, loadBrainPrefs } from "@/lib/brain-prefs";
import { getCurrentChat, setCurrentChat } from "@/lib/current-chat";
import { runKey, useRuns, type RunSummary } from "@/lib/run-watch";

/**
 * The floating orb (see scripts/orb.py for the window side).
 *
 * Three shapes, all in one always-on-top window the controller cuts to fit:
 *   orb   the ring alone. Click: back to the full OS. Drag: move it. Right-click: the card.
 *   peek  a pill beside the ring with what the assistant just said or finished. Fades back.
 *   card  status, running tasks, a quick ask box with the mic, and the orb's own settings.
 *
 * Drags are done by the controller from the real mouse; the page only says "pressed",
 * and ignores the click that follows a drag. Turns go to Hermes through /api/brain/ask,
 * into the same chat thread as the voice dock and the Chat page.
 */

type Prefs = {
  enabled: boolean; size: "s" | "m" | "l"; opacity: number; ghost: boolean; always: boolean;
  hide_taskbar: boolean; show_when_closed: boolean; peek: boolean; snap: boolean; fullscreen_hide: boolean;
};
type Ctl = {
  seq: number; mode: "orb" | "peek" | "card"; side: { x: "left" | "right"; y: "top" | "bottom" };
  prefs: Prefs; app: "open" | "orb" | "closed"; visible: boolean; focus_ask: number; sizes: Record<string, number>;
  keys?: Partial<Record<"toggle" | "ask" | "ghost", string>>;
};
type LiveState = "listening" | "thinking" | "working" | "speaking" | "idle";
type Live = {
  state?: LiveState; heard?: string; said?: string; tool?: string | null; model?: string;
  at?: number; turn_started?: number; speak_until?: number;
};
type Phase = "idle" | "listening" | "thinking" | "speaking";
type Peek = { label: string; text: string; tone: "agent" | "you" | "done" | "error"; at: number };

const CARD = { w: 340, h: 470 };
const PEEK_W = 300;
const PEEK_MS = 9000;
const mono = "font-[family-name:var(--font-mono)]";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function OrbView({ token, agent, model, nonce }: { token: string; agent: string; model: string | null; nonce: string }) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const voice = useVoice(token);
  const { runs } = useRuns(token);
  const [ctl, setCtl] = useState<Ctl | null>(null);
  const [live, setLive] = useState<Live>({ state: "idle" });
  const [theme, setTheme] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [heard, setHeard] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [view, setView] = useState<"main" | "settings">("main");
  const [peek, setPeek] = useState<Peek | null>(null);
  const [hover, setHover] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rec = useRef<Rec | null>(null);
  const finalText = useRef("");
  const down = useRef<{ x: number; y: number } | null>(null);
  const mode = ctl?.mode ?? "orb";
  const prefs = ctl?.prefs;
  const S = ctl?.sizes?.[prefs?.size ?? "m"] ?? 132;

  // A dark, chrome-free page: nothing of the Console's own layout shows here.
  useEffect(() => {
    const el = document.documentElement;
    el.style.background = "#05080c";
    document.body.style.background = "#05080c";
    document.body.style.overflow = "hidden";
    document.body.style.userSelect = "none";
  }, []);

  // ---- controller link: long-poll for state, report the viewport so it can cut the window to shape
  const metrics = useCallback(() => {
    const d = window.devicePixelRatio || 1;
    return { vw: String(Math.round(window.innerWidth * d)), vh: String(Math.round(window.innerHeight * d)), dpr: String(d) };
  }, []);
  const pull = useCallback(async (wait: number) => {
    const q = new URLSearchParams({ n: nonce, wait: String(wait), ...metrics() });
    const r = await fetch(`/api/orb?${q}`, { headers: auth, cache: "no-store" });
    const d = (await r.json()) as Ctl & { running?: boolean };
    if (d.seq) setCtl(d);
    return d;
  }, [auth, nonce, metrics]);
  useEffect(() => {
    let stop = false;
    (async () => {
      let seq = 0;
      while (!stop) {
        try {
          const d = await pull(seq);
          if (d.seq) seq = d.seq; else await sleep(2000);
        } catch { await sleep(2000); }
      }
    })();
    const onResize = () => requestAnimationFrame(() => void pull(0).catch(() => {}));
    window.addEventListener("resize", onResize);
    return () => { stop = true; window.removeEventListener("resize", onResize); };
  }, [pull]);

  const send = useCallback(async (body: Record<string, unknown>) => {
    const r = await fetch("/api/orb", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const d = r ? ((await r.json().catch(() => null)) as Ctl | null) : null;
    if (d?.seq) setCtl(d);
    return d;
  }, [auth]);
  const layout = useCallback((m: Ctl["mode"], focus = false) => {
    const box = m === "card" ? CARD : m === "peek" ? { w: S + PEEK_W, h: S } : { w: S, h: S };
    return send({ cmd: "layout", mode: m, ...box, focus });
  }, [send, S]);
  const setPref = (patch: Partial<Prefs>) => void send({ cmd: "prefs", prefs: patch });

  /** Back to the full OS, optionally on a given page (the main window listens on this channel). */
  const restore = useCallback((path?: string) => {
    if (path) {
      try { const ch = new BroadcastChannel("aos-orb"); ch.postMessage({ type: "navigate", path }); ch.close(); } catch { /* old browser */ }
    }
    setPeek(null);
    void send({ cmd: "restore", path });
  }, [send]);

  // ---- live turn mirror + theme
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const r = await fetch("/api/live", { headers: auth }).then((x) => x.json()).catch(() => null);
      if (!stop && r) setLive(r as Live);
    };
    void tick();
    const id = setInterval(() => void tick(), 1000);
    return () => { stop = true; clearInterval(id); };
  }, [auth]);
  const rawModel = live.model ?? model ?? "no model";
  useEffect(() => {
    const p = loadBrainPrefs();
    setTheme(p.theme !== "auto" ? p.theme : themeForModel(rawModel));
  }, [rawModel]);
  const { accent, glow } = BRAIN_THEMES[theme] ?? BRAIN_THEMES[0];

  const now = Date.now();
  const liveState: LiveState =
    live.state === "speaking" ? (live.speak_until && now < live.speak_until ? "speaking" : "idle")
    : live.state && live.state !== "idle" && live.at && now - live.at < 120_000 ? live.state : "idle";
  const running = runs.filter((r) => r.status === "running");
  const state = voice.speaking ? "SPEAKING"
    : phase === "listening" ? "LISTENING"
    : phase === "thinking" ? "THINKING"
    : liveState !== "idle" ? liveState.toUpperCase()
    : running.length ? `WORKING${running.length > 1 ? ` · ${running.length}` : ""}` : "IDLE";
  const active = state !== "IDLE";

  // ---- peek: what the assistant says or finishes, beside the orb
  const showPeek = useCallback((p: Omit<Peek, "at">) => {
    if (!ctl || ctl.prefs.ghost || !ctl.prefs.peek || !ctl.visible || ctl.mode === "card") return;
    setPeek({ ...p, at: Date.now() });
  }, [ctl]);
  const lastSaid = useRef<string | null>(null);
  const lastHeard = useRef<string | null>(null);
  useEffect(() => {
    const fresh = !!live.turn_started && Date.now() - live.turn_started < 180_000;
    if (lastSaid.current === null) { lastSaid.current = live.said ?? ""; lastHeard.current = live.heard ?? ""; return; }
    if (fresh && live.said && live.said !== lastSaid.current) showPeek({ label: agent.toUpperCase(), text: live.said, tone: "agent" });
    else if (fresh && live.heard && live.heard !== lastHeard.current && !live.said) showPeek({ label: "YOU", text: live.heard, tone: "you" });
    lastSaid.current = live.said ?? "";
    lastHeard.current = live.heard ?? "";
  }, [live.said, live.heard, live.turn_started, agent, showPeek]);
  const lastRuns = useRef<Map<string, RunSummary["status"]> | null>(null);
  useEffect(() => {
    const prev = lastRuns.current;
    lastRuns.current = new Map(runs.map((r) => [runKey(r), r.status]));
    if (!prev) return;
    for (const r of runs) {
      if (prev.get(runKey(r)) === "running" && (r.status === "done" || r.status === "error")) {
        showPeek({ label: r.status === "done" ? "DONE" : "STOPPED ON AN ERROR", text: r.title, tone: r.status === "done" ? "done" : "error" });
      }
    }
  }, [runs, showPeek]);
  // Open the pill when a peek arrives; fold it back after a while (not while the pointer rests on it).
  useEffect(() => {
    if (!peek || !ctl) return;
    if (ctl.mode === "orb") void layout("peek");
    const t = setTimeout(() => { if (!hover) { setPeek(null); } }, PEEK_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peek, hover]);
  useEffect(() => {
    if (!peek && ctl?.mode === "peek") void layout("orb");
  }, [peek, ctl?.mode, layout]);

  // ---- asking
  const dropRec = () => { const r = rec.current; rec.current = null; r?.abort(); };
  const ask = useCallback(async (text: string) => {
    const q = text.trim();
    if (!q) { setPhase("idle"); return; }
    dropRec();
    setHeard(q);
    setReply("");
    setError(null);
    setPhase("thinking");
    try {
      const r = await fetch("/api/brain/ask", {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify({ text: q, thread_id: getCurrentChat() ?? undefined }),
      });
      const data = (await r.json().catch(() => ({}))) as { reply?: string; error?: string; thread_id?: string };
      if (data.thread_id) setCurrentChat(data.thread_id);
      if (!r.ok || !data.reply) throw new Error(data.error ?? `ask ${r.status}`);
      setReply(data.reply);
      if (ctl?.mode !== "card") showPeek({ label: agent.toUpperCase(), text: data.reply, tone: "agent" });
      if (voice.enabled) { setPhase("speaking"); await voice.speak(data.reply); }
      setPhase("idle");
    } catch (e) {
      setError(e instanceof TypeError ? "Lost the connection to the Console. It may be restarting; ask again." : (e as Error).message);
      setPhase("idle");
    }
  }, [auth, voice, ctl?.mode, showPeek, agent]);

  const listen = useCallback(() => {
    if (phase === "listening") { rec.current?.stop(); return; }
    voice.stop();
    setError(null);
    dropRec();
    const r = makeRecognizer();
    if (!r) { setError("The mic needs Edge or Chrome."); return; }
    rec.current = r;
    finalText.current = "";
    setHeard("");
    setReply("");
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText.current += res[0].transcript; else interim += res[0].transcript;
      }
      setHeard((finalText.current + interim).trim());
    };
    r.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") setError(`mic: ${e.error.replace(/-/g, " ")}`); };
    r.onend = () => {
      if (rec.current !== r) return;
      rec.current = null;
      if (finalText.current.trim()) void ask(finalText.current); else setPhase("idle");
    };
    setPhase("listening");
    try { r.start(); } catch (e) { setError((e as Error).message); setPhase("idle"); }
  }, [phase, voice, ask]);
  useEffect(() => () => rec.current?.abort(), []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = typed.trim();
    if (!t || phase === "thinking") return;
    setTyped("");
    voice.stop();
    void ask(t);
  };

  // Talking from the orb itself: the pill shows what it hears as you speak.
  useEffect(() => {
    if (phase === "listening") showPeek({ label: "LISTENING", text: heard || "Go ahead…", tone: "you" });
    else if (phase === "thinking" && heard) showPeek({ label: "YOU", text: heard, tone: "you" });
  }, [phase, heard, showPeek]);

  // ---- card open/close
  const openCard = useCallback((focus = false) => {
    setPeek(null);
    setView("main");
    void layout("card", focus).then(() => { if (focus) setTimeout(() => inputRef.current?.focus(), 60); });
  }, [layout]);
  const closeCard = useCallback(() => { setView("main"); void layout("orb"); }, [layout]);

  // Ctrl+Alt+Space (anywhere): the controller bumps focus_ask.
  const lastFocus = useRef<number | null>(null);
  useEffect(() => {
    if (!ctl) return;
    if (lastFocus.current !== null && ctl.focus_ask !== lastFocus.current) openCard(true);
    lastFocus.current = ctl.focus_ask;
  }, [ctl, openCard]);

  // Esc folds the card; clicking away folds it too, unless a turn is in flight or something is typed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && mode === "card") { e.preventDefault(); closeCard(); }
      if (e.altKey && (e.key === "m" || e.key === "M")) { e.preventDefault(); listen(); }
    };
    const onBlur = () => {
      if (mode !== "card") return;
      setTimeout(() => {
        if (!document.hasFocus() && !typed && phase === "idle" && !rec.current) closeCard();
      }, 300);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("blur", onBlur); };
  }, [mode, closeCard, listen, typed, phase]);

  // ---- pointer: press hands the drag to the controller; a clean click acts
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    down.current = { x: e.screenX, y: e.screenY };
    void send({ cmd: "press" });
  };
  const clean = (e: React.MouseEvent) => {
    const d = down.current;
    down.current = null;
    return !!d && Math.abs(e.screenX - d.x) + Math.abs(e.screenY - d.y) <= 4;
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  if (!ctl) return <div style={{ width: S, height: S }} className="rounded-full bg-[#05080c]" />;

  const ring = (size: number) => (
    <Ring accent={accent} glow={glow} name={agent} active={active} size={size}
      alert={phase === "listening" ? "#f87171" : undefined} />
  );
  const chip = `${mono} rounded-full border px-2 py-0.5 text-[9px] leading-none`;
  const iconBtn = "flex h-7 w-7 items-center justify-center rounded-full text-white/45 transition-colors hover:bg-white/[0.07] hover:text-white/85";
  const toLeft = ctl.side.x === "right";
  const keys = { toggle: ctl.keys?.toggle ?? "Ctrl+Alt+C", ask: ctl.keys?.ask ?? "Ctrl+Alt+Space", ghost: ctl.keys?.ghost ?? "Ctrl+Alt+G" };
  const fromBottom = ctl.side.y === "bottom";

  // ---------------------------------------------------------------- orb
  if (mode === "orb") {
    return (
      <div
        style={{ width: S, height: S, background: "radial-gradient(circle at 50% 45%, #0d151d 0%, #05080c 70%)" }}
        className="relative flex cursor-pointer items-center justify-center rounded-full"
        onPointerDown={onDown}
        onClick={(e) => { if (clean(e)) restore(); }}
        onContextMenu={(e) => { e.preventDefault(); openCard(); }}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        title={`${agent}: click to open Agentic OS, drag to move, right-click for more`}
      >
        {ring(Math.round(S * 0.9))}
        {state !== "IDLE" && S >= 120 && (
          <span className={`${mono} pointer-events-none absolute bottom-[13%] text-[8px] font-bold tracking-[0.18em]`} style={{ color: phase === "listening" ? "#f87171" : accent }}>{state}</span>
        )}
        {prefs?.ghost && <Ghost className="pointer-events-none absolute right-[18%] top-[18%] h-3 w-3 text-white/50" />}
        {/* hover controls: ask and mic, at the bottom of the ring */}
        <div className={`absolute bottom-[4%] flex gap-1 transition-opacity duration-200 ${hover && !prefs?.ghost ? "opacity-100" : "pointer-events-none opacity-0"}`}>
          <button type="button" onPointerDown={stop} onClick={(e) => { stop(e); listen(); }} title="Talk (Alt+M)"
            className={`flex h-6 w-6 items-center justify-center rounded-full border border-white/10 bg-[#05080c]/90 ${phase === "listening" ? "text-red-400" : "text-white/70 hover:text-white"}`}>
            <Mic className="h-3 w-3" />
          </button>
          <button type="button" onPointerDown={stop} onClick={(e) => { stop(e); openCard(true); }} title={`Ask (${keys.ask})`}
            className="flex h-6 w-6 items-center justify-center rounded-full border border-white/10 bg-[#05080c]/90 text-white/70 hover:text-white">
            <Send className="h-3 w-3" />
          </button>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------- peek
  if (mode === "peek") {
    const p = peek;
    const tone = p?.tone === "error" ? "#f87171" : p?.tone === "you" ? "rgba(255,255,255,0.45)" : accent;
    return (
      <div
        style={{ width: S + PEEK_W, height: S, flexDirection: toLeft ? "row-reverse" : "row" }}
        className="flex items-center rounded-full border border-white/[0.07] bg-[#070b10]"
        onPointerDown={onDown}
        onClick={(e) => { if (clean(e)) openCard(); }}
        onContextMenu={(e) => { e.preventDefault(); openCard(); }}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
      >
        <div className="flex shrink-0 items-center justify-center" style={{ width: S, height: S }}>{ring(Math.round(S * 0.86))}</div>
        <div className={`min-w-0 flex-1 ${toLeft ? "pl-6 pr-1" : "pl-1 pr-6"}`}>
          {p && (
            <>
              <div className={`${mono} mb-1 flex items-center gap-1.5 text-[9px] font-bold tracking-[0.16em]`} style={{ color: tone }}>
                {p.tone === "done" && <CheckCircle2 className="h-3 w-3" />}
                {p.tone === "error" && <AlertCircle className="h-3 w-3" />}
                {p.label}
              </div>
              <p className="line-clamp-4 text-[12px] leading-snug text-white/85">{p.text}</p>
            </>
          )}
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------- card
  const recent = runs.filter((r) => r.status !== "running" && r.ended && Date.now() - (r.ended ?? 0) < 6 * 3600_000).slice(0, 2);
  const toggle = (k: keyof Prefs, label: string, hint?: string) => (
    <label className="flex cursor-pointer items-start justify-between gap-3 py-1.5">
      <span className="min-w-0">
        <span className="block text-[12px] text-white/85">{label}</span>
        {hint && <span className="block text-[10.5px] leading-snug text-white/40">{hint}</span>}
      </span>
      <input type="checkbox" checked={!!prefs?.[k]} onChange={(e) => setPref({ [k]: e.target.checked } as Partial<Prefs>)}
        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-emerald-400" />
    </label>
  );

  return (
    <div style={{ width: CARD.w, height: CARD.h, flexDirection: fromBottom ? "column-reverse" : "column" }}
      className="flex overflow-hidden rounded-[22px] border border-white/[0.08] bg-[#070b10] text-white">
      {/* header: the drag handle */}
      <div className="flex shrink-0 cursor-grab items-center gap-2.5 px-3 py-2.5 active:cursor-grabbing"
        style={{ flexDirection: toLeft ? "row-reverse" : "row" }}
        onPointerDown={onDown} onClick={() => { down.current = null; }}>
        {ring(52)}
        <div className={`min-w-0 flex-1 ${toLeft ? "text-right" : ""}`}>
          <div className="text-[13px] font-medium">{agent}</div>
          <div className={`mt-1 flex flex-wrap gap-1 ${toLeft ? "justify-end" : ""}`}>
            <span className={chip} style={{ borderColor: accent, color: phase === "listening" ? "#f87171" : accent }}>● {state}</span>
            <span className={`${chip} border-white/15 text-white/55`}>{modelLabel(rawModel)}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center" onPointerDown={stop}>
          <button type="button" onClick={() => restore()} title={`Open Agentic OS (${keys.toggle})`} className={iconBtn}><Maximize2 className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => setView((v) => (v === "settings" ? "main" : "settings"))} title="Orb settings" className={iconBtn} aria-pressed={view === "settings"}>
            <Settings2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={closeCard} title="Back to the orb (Esc)" className={iconBtn}><Minus className="h-3.5 w-3.5" /></button>
        </div>
      </div>

      <div className="h-px shrink-0 bg-white/[0.06]" />

      {view === "settings" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          <div className={`${mono} mb-1 mt-1 text-[9px] uppercase tracking-[0.18em] text-white/35`}>Orb</div>
          <div className="flex items-center justify-between py-1.5">
            <span className="text-[12px] text-white/85">Size</span>
            <div className="flex gap-1">
              {(["s", "m", "l"] as const).map((s) => (
                <button key={s} type="button" onClick={() => setPref({ size: s })}
                  className={`${mono} h-6 w-7 rounded-md border text-[10px] ${prefs?.size === s ? "text-[#04120c]" : "border-white/10 text-white/60 hover:text-white"}`}
                  style={prefs?.size === s ? { background: accent, borderColor: accent } : undefined}>{s.toUpperCase()}</button>
              ))}
            </div>
          </div>
          <div className="py-1.5">
            <div className="flex items-center justify-between text-[12px] text-white/85">
              <span>Resting opacity</span><span className={`${mono} text-[10px] text-white/45`}>{Math.round((prefs?.opacity ?? 0.92) * 100)}%</span>
            </div>
            <input type="range" min={30} max={100} step={5} value={Math.round((prefs?.opacity ?? 0.92) * 100)}
              onChange={(e) => setPref({ opacity: Number(e.target.value) / 100 })} className="mt-1 w-full accent-emerald-400" />
            <div className="text-[10.5px] text-white/40">Full strength while the pointer is on it.</div>
          </div>
          {toggle("ghost", "Ghost mode", `Faint, and clicks pass straight through. ${keys.ghost} switches it from anywhere.`)}
          {toggle("snap", "Snap to screen edges")}
          {toggle("peek", `Show what ${agent} says`, "A short note slides out beside the orb, then folds away.")}
          {toggle("fullscreen_hide", "Step aside for full-screen apps", "Video, games and presentations stay clear.")}
          <div className={`${mono} mb-1 mt-3 text-[9px] uppercase tracking-[0.18em] text-white/35`}>When to show it</div>
          {toggle("hide_taskbar", "Fold the OS out of the taskbar", "Minimizing Agentic OS turns it into the orb.")}
          {toggle("show_when_closed", "Keep the orb when the OS is closed")}
          {toggle("always", "Keep the orb up while the OS is open")}
          <div className={`${mono} mb-1 mt-3 text-[9px] uppercase tracking-[0.18em] text-white/35`}>Keys</div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pb-2 text-[11px]">
            {[[keys.toggle, "Fold the OS into the orb, or bring it back"], [keys.ask, `Ask ${agent} from any app`], [keys.ghost, "Ghost mode"], ["Alt+M", "Talk (while the orb has focus)"]].map(([k, v]) => (
              <div key={k} className="contents"><dt className={`${mono} text-white/60`}>{k}</dt><dd className="text-white/45">{v}</dd></div>
            ))}
          </dl>
          <button type="button" onClick={() => void send({ cmd: "dismiss" })} className="mb-2 text-[11px] text-white/40 underline-offset-2 hover:text-white/70 hover:underline">
            Hide the orb until the OS is minimized again
          </button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {(heard || reply || error || phase !== "idle") ? (
            <div className="space-y-1.5 text-[12.5px] leading-snug">
              {heard && <div className="text-white/50"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em] text-white/30`}>YOU</span>{heard}</div>}
              {reply ? (
                <div className="whitespace-pre-wrap text-white/85"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em]`} style={{ color: accent }}>{agent.toUpperCase()}</span>{reply}</div>
              ) : phase === "thinking" ? (
                <div className={`${mono} flex items-center gap-1.5 text-[10px] text-white/40`}><Loader2 className="h-3 w-3 animate-spin" />thinking…</div>
              ) : phase === "listening" ? (
                <div className={`${mono} text-[10px] text-red-300/80`}>listening… click the mic again when you&apos;re done</div>
              ) : null}
              {error && <div className="text-[11.5px] text-red-300/90">{error}</div>}
              {reply && getCurrentChat() && (
                <button type="button" onClick={() => restore(`/chat?thread=${getCurrentChat()}`)} className="text-[11px] text-white/40 underline-offset-2 hover:text-white/75 hover:underline">
                  Continue in Chat
                </button>
              )}
            </div>
          ) : liveState !== "idle" && (live.said || live.heard) ? (
            <div className="space-y-1.5 text-[12.5px] leading-snug">
              {live.heard && <div className="text-white/50"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em] text-white/30`}>YOU</span>{live.heard}</div>}
              {live.said && <div className="text-white/85"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em]`} style={{ color: accent }}>{agent.toUpperCase()}</span>{live.said}</div>}
              {liveState === "working" && live.tool && <div className={`${mono} text-[10px] text-white/40`}>using {live.tool}…</div>}
            </div>
          ) : (
            <p className="text-[12px] leading-relaxed text-white/40">
              Ask {agent} anything without leaving what you&apos;re in. {keys.ask} opens this from any app; the mic button (or Alt+M) lets you talk.
            </p>
          )}

          {(running.length > 0 || recent.length > 0) && (
            <div>
              <div className={`${mono} mb-1.5 text-[9px] uppercase tracking-[0.18em] text-white/35`}>Tasks</div>
              <ul className="space-y-1">
                {[...running, ...recent].slice(0, 5).map((r) => (
                  <li key={runKey(r)}>
                    <button type="button" onClick={() => restore(`/chat?thread=${r.thread_id}`)}
                      className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] text-white/75 hover:bg-white/[0.05]">
                      {r.status === "running" ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" style={{ color: accent }} />
                        : r.status === "done" ? <CheckCircle2 className="h-3 w-3 shrink-0 text-white/40" />
                        : <AlertCircle className="h-3 w-3 shrink-0 text-red-300/80" />}
                      <span className="truncate">{r.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {view === "main" && (
        <form onSubmit={submit} className="flex shrink-0 items-center gap-1 border-t border-white/[0.06] px-2 py-2">
          <button type="button" onClick={voice.toggle} title={voice.enabled ? `Mute ${agent}` : `Let ${agent} speak`} className={iconBtn}>
            {voice.enabled ? <Volume2 className="h-3.5 w-3.5" style={{ color: accent }} /> : <VolumeX className="h-3.5 w-3.5" />}
          </button>
          <input ref={inputRef} value={typed} onChange={(e) => setTyped(e.target.value)}
            placeholder={phase === "listening" ? "Listening…" : `Message ${agent}…`} aria-label={`Message ${agent}`}
            className="min-w-0 flex-1 bg-transparent px-1.5 text-[12.5px] text-white outline-none placeholder:text-white/30" style={{ userSelect: "text" }} />
          {typed.trim() ? (
            <button type="submit" disabled={phase === "thinking"} title="Send (Enter)" className={iconBtn}><Send className="h-3.5 w-3.5" /></button>
          ) : (
            <button type="button" onClick={listen} title={phase === "listening" ? "Stop listening" : "Talk (Alt+M)"}
              className={`${iconBtn} ${phase === "listening" ? "!text-red-400" : ""}`}>
              {phase === "listening" ? <X className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            </button>
          )}
        </form>
      )}
    </div>
  );
}
