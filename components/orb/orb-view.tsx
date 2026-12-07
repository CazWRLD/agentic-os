"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Maximize2, Mic, Minus, Send, Settings2, Square, Volume2, VolumeX } from "lucide-react";
import { Ring, modelLabel, themeForModel } from "@/components/orb/ring";
import { BrainSwitcher } from "@/components/brain-switcher";
import { makeRecognizer, type Rec } from "@/components/voice/voice-dock";
import { useVoice } from "@/components/voice/use-voice";
import { bargeIn, setHearing, stopAllSpeech } from "@/components/voice/speech";
import { BRAIN_PREFS_EVENT, BRAIN_THEMES, loadBrainPrefs } from "@/lib/brain-prefs";
import { getCurrentChat, setCurrentChat } from "@/lib/current-chat";
import { runKey, useRuns } from "@/lib/run-watch";

/**
 * The orb's card: what opens from the floating orb (right-click, its ask/mic buttons,
 * or the ask hotkey). Status, running tasks, a quick ask box with the mic, voice, and
 * the orb's settings.
 *
 * The orb itself is painted natively by scripts/orb.py; this page lives in a browser
 * window the controller keeps loaded and hidden, and shows only while the card is open.
 * It tells the controller what it is doing (listening, thinking, speaking) so the orb
 * can show it, and hands replies that land while the card is closed to the orb, which
 * slides them out as a note. Turns go to Hermes through /api/brain/ask, into the same
 * chat thread as the voice dock and the Chat page.
 */

type Prefs = {
  enabled: boolean; size: "s" | "m" | "l"; opacity: number; ghost: boolean; always: boolean;
  hide_taskbar: boolean; show_when_closed: boolean; peek: boolean; snap: boolean; fullscreen_hide: boolean;
};
type Ctl = {
  seq: number; mode: "orb" | "card"; side: { x: "left" | "right"; y: "top" | "bottom" };
  prefs: Prefs; app: "open" | "orb" | "closed"; visible: boolean; focus_ask: number; mic: number;
  keys?: Partial<Record<"toggle" | "ask" | "ghost", string>>;
};
type LiveState = "listening" | "thinking" | "working" | "speaking" | "idle";
type Live = {
  state?: LiveState; heard?: string; said?: string; tool?: string | null; model?: string;
  at?: number; turn_started?: number; speak_until?: number;
};
type Phase = "idle" | "listening" | "thinking" | "speaking";

const CARD = { w: 340, h: 470 };
const mono = "font-[family-name:var(--font-mono)]";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function OrbView({ token, agent, model, nonce }: { token: string; agent: string; model: string | null; nonce: string }) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const voice = useVoice(token);
  const { runs } = useRuns(token);
  const [ctl, setCtl] = useState<Ctl | null>(null);
  const [live, setLive] = useState<Live>({ state: "idle" });
  const [theme, setTheme] = useState(0);
  const [locked, setLocked] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [heard, setHeard] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [view, setView] = useState<"main" | "settings">("main");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rec = useRef<Rec | null>(null);
  const finalText = useRef("");
  const mode = ctl?.mode ?? "orb";
  const prefs = ctl?.prefs;

  // A dark, chrome-free page: nothing of the Console's own layout shows here.
  useEffect(() => {
    document.documentElement.style.background = "#070b10";
    document.body.style.background = "#070b10";
    document.body.style.overflow = "hidden";
    document.body.style.userSelect = "none";
  }, []);

  // ---- controller link: long-poll for state; report the viewport so the window can be cut to the card
  const pull = useCallback(async (wait: number) => {
    const d = window.devicePixelRatio || 1;
    const q = new URLSearchParams({ n: nonce, wait: String(wait), vw: String(Math.round(innerWidth * d)), vh: String(Math.round(innerHeight * d)), dpr: String(d) });
    const r = await fetch(`/api/orb?${q}`, { headers: auth, cache: "no-store" });
    const data = (await r.json()) as Ctl;
    if (data.seq) setCtl(data);
    return data;
  }, [auth, nonce]);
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
  const setPref = (patch: Partial<Prefs>) => void send({ cmd: "prefs", prefs: patch });
  const closeCard = useCallback(() => { setView("main"); void send({ cmd: "layout", mode: "orb" }); }, [send]);

  /** Back to the full OS, optionally on a given page (the main window listens on this channel). */
  const restore = useCallback((path?: string) => {
    if (path) {
      try { const ch = new BroadcastChannel("aos-orb"); ch.postMessage({ type: "navigate", path }); ch.close(); } catch { /* old browser */ }
    }
    void send({ cmd: "restore", path });
  }, [send]);

  // ---- live turn mirror + theme (the Brain view's colour choice applies here too)
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const r = await fetch("/api/live", { headers: auth }).then((x) => x.json()).catch(() => null);
      if (!stop && r) setLive(r as Live);
    };
    void tick();
    const id = setInterval(() => void tick(), 1500);
    return () => { stop = true; clearInterval(id); };
  }, [auth]);
  const rawModel = live.model ?? model ?? "no model";
  useEffect(() => {
    const apply = () => {
      const p = loadBrainPrefs();
      setLocked(p.theme !== "auto");
      setTheme(p.theme !== "auto" ? p.theme : themeForModel(rawModel));
    };
    apply();
    window.addEventListener(BRAIN_PREFS_EVENT, apply);
    window.addEventListener("storage", apply);
    return () => { window.removeEventListener(BRAIN_PREFS_EVENT, apply); window.removeEventListener("storage", apply); };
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

  // Tell the orb what this page is doing, so the ring shows it even with the card closed.
  const statusKey = `${voice.speaking}|${phase}|${accent}|${locked}|${rawModel}|${agent}`;
  useEffect(() => {
    const post = () => void send({
      cmd: "status", speaking: voice.speaking, listening: phase === "listening", thinking: phase === "thinking",
      accent: locked ? accent : undefined, accent_locked: locked, model: rawModel, agent,
    });
    post();
    const id = setInterval(post, 45_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKey]);

  // ---- asking
  const modeRef = useRef(mode);
  modeRef.current = mode;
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
      // Card already closed? The orb slides the answer out instead.
      if (modeRef.current !== "card") void send({ cmd: "peek", label: agent.toUpperCase(), text: data.reply, tone: "agent" });
      if (voice.enabled) { setPhase("speaking"); await voice.speak(data.reply); }
      setPhase("idle");
    } catch (e) {
      const msg = e instanceof TypeError ? "Lost the connection to the Console. It may be restarting; ask again." : (e as Error).message;
      setError(msg);
      if (modeRef.current !== "card") void send({ cmd: "peek", label: "COULDN'T ASK", text: msg, tone: "error" });
      setPhase("idle");
    }
  }, [auth, voice, send, agent]);

  const listen = useCallback(() => {
    if (phase === "listening") { rec.current?.stop(); return; }
    voice.stop();
    bargeIn(); // the user is talking: stop every voice, in every window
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
      setHearing(false);
      if (rec.current !== r) return;
      rec.current = null;
      if (finalText.current.trim()) void ask(finalText.current); else setPhase("idle");
    };
    setPhase("listening");
    setHearing(true);
    try { r.start(); } catch (e) { setHearing(false); setError((e as Error).message); setPhase("idle"); }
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

  // The controller opened the card for typing (ask hotkey / button) or talking (mic button / middle-click).
  const seen = useRef<{ focus: number; mic: number } | null>(null);
  useEffect(() => {
    if (!ctl) return;
    const prev = seen.current;
    seen.current = { focus: ctl.focus_ask, mic: ctl.mic };
    if (!prev) return;
    if (ctl.focus_ask !== prev.focus) { setView("main"); setTimeout(() => inputRef.current?.focus(), 80); }
    if (ctl.mic !== prev.mic) { setView("main"); if (phase !== "listening") listen(); }
  }, [ctl, listen, phase]);

  // Esc folds the card; clicking away folds it too, unless a turn is in flight or something is typed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && mode === "card") { e.preventDefault(); closeCard(); }
      if (e.altKey && (e.key === "m" || e.key === "M")) { e.preventDefault(); listen(); }
    };
    const onBlur = () => {
      if (mode !== "card") return;
      setTimeout(() => {
        if (!document.hasFocus() && !typed && phase !== "listening" && !rec.current) closeCard();
      }, 250);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("blur", onBlur); };
  }, [mode, closeCard, listen, typed, phase]);

  if (!ctl || mode !== "card") return <div className="h-screen w-screen bg-[#070b10]" />;

  const chip = `${mono} rounded-full border px-2 py-[3px] text-[9px] leading-none`;
  const iconBtn = "flex h-7 w-7 items-center justify-center rounded-full text-white/45 transition-colors hover:bg-white/[0.07] hover:text-white/90";
  const toLeft = ctl.side.x === "right";
  const fromBottom = ctl.side.y === "bottom";
  const keys = { toggle: ctl.keys?.toggle ?? "Ctrl+Alt+C", ask: ctl.keys?.ask ?? "Ctrl+Alt+A", ghost: ctl.keys?.ghost ?? "Ctrl+Alt+G" };
  const recent = runs.filter((r) => r.status !== "running" && r.ended && Date.now() - (r.ended ?? 0) < 6 * 3600_000).slice(0, 3);
  const stateColor = phase === "listening" ? "#f87171" : accent;
  const toggle = (k: keyof Prefs, label: string, hint?: string) => (
    <label className="flex cursor-pointer items-start justify-between gap-3 py-1.5">
      <span className="min-w-0">
        <span className="block text-[12px] text-white/85">{label}</span>
        {hint && <span className="block text-[10.5px] leading-snug text-white/40">{hint}</span>}
      </span>
      <button type="button" role="switch" aria-checked={!!prefs?.[k]} onClick={() => setPref({ [k]: !prefs?.[k] } as Partial<Prefs>)}
        className="relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors"
        style={{ background: prefs?.[k] ? accent : "rgba(255,255,255,0.14)" }}>
        <span className="absolute top-0.5 h-3 w-3 rounded-full bg-[#070b10] transition-all" style={{ left: prefs?.[k] ? 14 : 2 }} />
      </button>
    </label>
  );

  return (
    <div style={{ width: CARD.w, height: CARD.h, flexDirection: fromBottom ? "column-reverse" : "column", animation: "aos-card-in .18s ease-out" }}
      className="flex overflow-hidden rounded-[18px] border border-white/[0.07] bg-[#070b10] text-white">
      <style>{`@keyframes aos-card-in { from { opacity: 0; transform: scale(.97) } to { opacity: 1; transform: none } }`}</style>
      {/* header */}
      <div className="flex shrink-0 items-center gap-3 px-3.5 py-3" style={{ flexDirection: toLeft ? "row-reverse" : "row" }}>
        <button type="button" onClick={() => restore()} className="shrink-0 rounded-full">
          <Ring accent={accent} glow={glow} name={agent} active={state !== "IDLE"} size={46} alert={phase === "listening" ? "#f87171" : undefined} />
        </button>
        <div className={`min-w-0 flex-1 ${toLeft ? "text-right" : ""}`}>
          <div className="text-[13.5px] font-medium tracking-tight">{agent}</div>
          <div className={`mt-1 flex flex-wrap gap-1 ${toLeft ? "justify-end" : ""}`}>
            <span className={chip} style={{ borderColor: `${stateColor}88`, color: stateColor }}>● {state}</span>
            <BrainSwitcher token={token} label={modelLabel(rawModel)} mono={mono} accent={accent} className={`${chip} border-white/12 text-white/50`} />
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" onClick={() => restore()} aria-label="Open Dark Horse" className={iconBtn}><Maximize2 className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => setView((v) => (v === "settings" ? "main" : "settings"))} aria-label="Orb settings" aria-pressed={view === "settings"}
            className={`${iconBtn} ${view === "settings" ? "!text-white/90 bg-white/[0.07]" : ""}`}>
            <Settings2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={closeCard} aria-label="Back to the orb" className={iconBtn}><Minus className="h-3.5 w-3.5" /></button>
        </div>
      </div>

      <div className="h-px shrink-0 bg-white/[0.06]" />

      {view === "settings" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2 [scrollbar-width:thin]">
          <div className={`${mono} mb-1 mt-1 text-[9px] uppercase tracking-[0.18em] text-white/35`}>Look</div>
          <div className="flex items-center justify-between py-1.5">
            <span className="text-[12px] text-white/85">Size <span className="text-white/35">· or scroll on the orb</span></span>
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
              onChange={(e) => setPref({ opacity: Number(e.target.value) / 100 })} className="mt-1 w-full" style={{ accentColor: accent }} />
            <div className="text-[10.5px] text-white/40">Full strength while the pointer is on it.</div>
          </div>
          {toggle("peek", `Show what ${agent} says`, "A short note slides out beside the orb, then folds away.")}
          {toggle("ghost", "Ghost mode", `Faint, and clicks pass straight through. ${keys.ghost} switches it from anywhere.`)}
          {toggle("snap", "Snap to screen edges")}
          {toggle("fullscreen_hide", "Step aside for full-screen apps", "Video, games and presentations stay clear.")}
          <div className={`${mono} mb-1 mt-3 text-[9px] uppercase tracking-[0.18em] text-white/35`}>When it shows</div>
          {toggle("hide_taskbar", "Fold the OS out of the taskbar", "Minimizing Dark Horse turns it into the orb.")}
          {toggle("show_when_closed", "Keep the orb when the OS is closed")}
          {toggle("always", "Keep the orb up while the OS is open")}
          <div className={`${mono} mb-1.5 mt-3 text-[9px] uppercase tracking-[0.18em] text-white/35`}>On the orb</div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
            {[["Click", "Open Dark Horse"], ["Drag", "Move it"], ["Right-click", "This card"], ["Middle-click", `Talk to ${agent}`], ["Scroll", "Bigger or smaller"],
              [keys.toggle, "Fold the OS in, or bring it back"], [keys.ask, `Ask ${agent} from any app`], [keys.ghost, "Ghost mode"]].map(([k, v]) => (
              <div key={k} className="contents"><dt className={`${mono} text-white/60`}>{k}</dt><dd className="text-white/45">{v}</dd></div>
            ))}
          </dl>
          <button type="button" onClick={() => void send({ cmd: "dismiss" })} className="my-3 text-[11px] text-white/40 underline-offset-2 hover:text-white/70 hover:underline">
            Hide the orb until the OS is minimized again
          </button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5 [scrollbar-width:thin]">
          {(heard || reply || error || phase !== "idle") ? (
            <div className="space-y-2 text-[12.5px] leading-relaxed">
              {heard && <div className="text-white/50"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em] text-white/30`}>YOU</span>{heard}</div>}
              {reply ? (
                <div className="whitespace-pre-wrap text-white/90"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em]`} style={{ color: accent }}>{agent.toUpperCase()}</span>{reply}</div>
              ) : phase === "thinking" ? (
                <div className={`${mono} flex items-center gap-1.5 text-[10px] text-white/40`}><Loader2 className="h-3 w-3 animate-spin" />thinking…</div>
              ) : phase === "listening" ? (
                <div className={`${mono} flex items-center gap-2 text-[10px] text-red-300/85`}>
                  <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-red-400" /></span>
                  listening… stop when you&apos;re done
                </div>
              ) : null}
              {error && <div className="text-[11.5px] text-red-300/90">{error}</div>}
              {reply && (
                <div className="flex gap-3 pt-0.5">
                  {getCurrentChat() && (
                    <button type="button" onClick={() => restore(`/chat?thread=${getCurrentChat()}`)} className="text-[11px] text-white/40 underline-offset-2 hover:text-white/75 hover:underline">
                      Continue in Chat
                    </button>
                  )}
                  <button type="button" onClick={() => (voice.speaking ? (voice.stop(), stopAllSpeech()) : void voice.speak(reply))} className="text-[11px] text-white/40 underline-offset-2 hover:text-white/75 hover:underline">
                    {voice.speaking ? "Stop reading" : "Read it aloud"}
                  </button>
                </div>
              )}
            </div>
          ) : liveState !== "idle" && (live.said || live.heard) ? (
            <div className="space-y-2 text-[12.5px] leading-relaxed">
              {live.heard && <div className="text-white/50"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em] text-white/30`}>YOU</span>{live.heard}</div>}
              {live.said && <div className="text-white/90"><span className={`${mono} mr-2 text-[9px] tracking-[0.15em]`} style={{ color: accent }}>{agent.toUpperCase()}</span>{live.said}</div>}
              {liveState === "working" && live.tool && <div className={`${mono} text-[10px] text-white/40`}>using {live.tool}…</div>}
            </div>
          ) : (
            <div className="pt-1 text-[12px] leading-relaxed text-white/40">
              Ask {agent} anything without leaving what you&apos;re in.
              <div className={`${mono} mt-2 flex flex-wrap gap-1.5 text-[9.5px] text-white/45`}>
                <span className="rounded border border-white/10 px-1.5 py-0.5">{keys.ask} from any app</span>
                <span className="rounded border border-white/10 px-1.5 py-0.5">middle-click the orb to talk</span>
              </div>
            </div>
          )}

          {(running.length > 0 || recent.length > 0) && (
            <div>
              <div className={`${mono} mb-1.5 text-[9px] uppercase tracking-[0.18em] text-white/35`}>Tasks</div>
              <ul className="space-y-0.5">
                {[...running, ...recent].slice(0, 5).map((r) => (
                  <li key={runKey(r)}>
                    <button type="button" onClick={() => restore(`/chat?thread=${r.thread_id}`)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-white/75 transition-colors hover:bg-white/[0.05]">
                      {r.status === "running" ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" style={{ color: accent }} />
                        : r.status === "done" ? <CheckCircle2 className="h-3 w-3 shrink-0 text-white/35" />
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
        <form onSubmit={submit} className="flex shrink-0 items-center gap-1 border-t border-white/[0.06] px-2.5 py-2.5">
          <button type="button" onClick={voice.toggle} aria-label={voice.enabled ? "Mute" : "Unmute"} className={iconBtn}>
            {voice.enabled ? <Volume2 className="h-3.5 w-3.5" style={{ color: accent }} /> : <VolumeX className="h-3.5 w-3.5" />}
          </button>
          <div className="flex min-w-0 flex-1 items-center rounded-full border border-white/[0.08] bg-white/[0.03] pl-3 pr-1 focus-within:border-white/20">
            <input ref={inputRef} value={typed} onChange={(e) => setTyped(e.target.value)}
              placeholder={phase === "listening" ? "Listening…" : `Message ${agent}…`} aria-label={`Message ${agent}`}
              className="h-8 min-w-0 flex-1 bg-transparent text-[12.5px] text-white outline-none placeholder:text-white/30" style={{ userSelect: "text" }} />
            {typed.trim() ? (
              <button type="submit" disabled={phase === "thinking"} aria-label="Send" className="flex h-6 w-6 items-center justify-center rounded-full text-[#04120c] disabled:opacity-40" style={{ background: accent }}>
                <Send className="h-3 w-3" />
              </button>
            ) : (
              <button type="button" onClick={listen} aria-label={phase === "listening" ? "Stop listening" : "Talk"}
                className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors ${phase === "listening" ? "bg-red-400 text-[#1a0505]" : "text-white/55 hover:text-white"}`}>
                {phase === "listening" ? <Square className="h-2.5 w-2.5" /> : <Mic className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
