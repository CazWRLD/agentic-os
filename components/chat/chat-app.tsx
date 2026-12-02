"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp, CalendarCheck, Check, ChevronRight, Globe, Inbox, Loader2, Mic, Orbit, PanelLeftClose, PanelLeftOpen,
  PanelRightClose, PanelRightOpen, Plus, Search, Square, Trash2, Wrench,
} from "lucide-react";
import { Markdown } from "./markdown";
import { BrowserPanel, useBrowser } from "./browser-panel";
import { makeRecognizer, type Rec } from "@/components/voice/voice-dock";
import type { ChatPart, ChatStep, ChatSummary, ChatThread, ChatTurn } from "@/lib/chats";
import { getCurrentChat, setCurrentChat } from "@/lib/current-chat";

/**
 * The Chat page: a window onto Hermes.
 *
 * Each turn streams as it happens. Reply text types out, and every tool call
 * Hermes makes shows as a step row in line with the text (running, then done,
 * with what went in and what came back). Stop or Esc ends the run. Threads
 * are kept by the Console and listed on the left. Pages the assistant visits,
 * and any link you click, open in the browser panel on the right.
 */

type Turn = ChatTurn;
type AssistantTurn = Extract<Turn, { role: "assistant" }>;

type Event =
  | { type: "thread"; id: string; title: string }
  | { type: "start"; run_id: string }
  | { type: "text"; text: string }
  | { type: "step"; index: number; tool: string; input?: string }
  | { type: "step_done"; index: number; output?: string }
  | { type: "done"; usage?: { input_tokens: number; output_tokens: number } }
  | { type: "stopped" }
  | { type: "error"; message: string };

// Tool calls that visit a page: their URL opens as an assistant tab in the browser panel.
const BROWSING_TOOL = /browser|navigate|visit|open_?url|goto|web_?extract|fetch|scrape|crawl|screenshot/i;
const URL_RE = /https?:\/\/[^\s"'<>)\]}]+/;

const PANEL_KEY = "aos.chat.panel";

export function ChatApp({ token, agent }: { token: string; agent: string }) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const browser = useBrowser(token);

  const [threads, setThreads] = useState<ChatSummary[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showThreads, setShowThreads] = useState(true);
  const [mobileList, setMobileList] = useState(false);
  const [panelW, setPanelW] = useState(46); // % of the width, when the browser panel is open
  const [listening, setListening] = useState(false);

  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const rec = useRef<Rec | null>(null);
  const split = useRef<HTMLDivElement | null>(null);

  // ---- threads -------------------------------------------------------------

  const loadThreads = useCallback(async () => {
    try {
      const r = await fetch("/api/chat/threads", { headers: auth });
      if (r.ok) setThreads(((await r.json()) as { threads: ChatSummary[] }).threads);
    } catch { /* list stays as is */ }
  }, [auth]);

  const openThread = useCallback(async (id: string | null, quiet = false) => {
    if (running) return;
    setError(null);
    setThreadId(id);
    setCurrentChat(id); // the Brain view text box continues this conversation
    const u = new URL(window.location.href);
    if (id) u.searchParams.set("thread", id); else u.searchParams.delete("thread");
    window.history.replaceState(null, "", u);
    if (!id) { setTurns([]); box.current?.focus(); return; }
    try {
      const r = await fetch(`/api/chat/threads/${id}`, { headers: auth });
      if (r.status === 404 && quiet) { void openThreadRef.current(null); return; } // remembered chat was deleted
      if (!r.ok) throw new Error(r.status === 404 ? "That chat no longer exists." : `load ${r.status}`);
      const t = (await r.json()) as ChatThread;
      stick.current = true;
      setTurns(t.turns);
    } catch (e) {
      setError((e as Error).message);
      setTurns([]);
    }
  }, [auth, running]);

  const openThreadRef = useRef(openThread);
  openThreadRef.current = openThread;

  const removeThread = useCallback(async (id: string) => {
    await fetch(`/api/chat/threads/${id}`, { method: "DELETE", headers: auth }).catch(() => {});
    if (id === threadId) void openThread(null);
    void loadThreads();
  }, [auth, threadId, openThread, loadThreads]);

  useEffect(() => {
    void loadThreads();
    const here = new URL(window.location.href);
    const id = here.searchParams.get("thread");
    // ?q= comes from the Today ask bar or the Ctrl K box: start a fresh chat with it.
    const q = here.searchParams.get("q");
    if (q && !id) {
      here.searchParams.delete("q");
      window.history.replaceState(null, "", here);
      void sendRef.current(q);
    } else {
      // No thread in the URL: pick up the conversation the Brain view text box was in.
      if (id) void openThread(id);
      else { const last = getCurrentChat(); if (last) void openThread(last, true); }
    }
    try {
      const s = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "{}") as { w?: number; threads?: boolean };
      if (typeof s.w === "number") setPanelW(Math.min(70, Math.max(25, s.w)));
      if (typeof s.threads === "boolean") setShowThreads(s.threads);
    } catch { /* defaults */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try { localStorage.setItem(PANEL_KEY, JSON.stringify({ w: panelW, threads: showThreads })); } catch { /* not remembered */ }
  }, [panelW, showThreads]);

  // ---- streaming a turn ----------------------------------------------------

  /** Apply one event to the in-flight assistant turn (always the last turn). */
  const apply = useCallback((ev: Event) => {
    setTurns((ts) => {
      const last = ts[ts.length - 1];
      if (!last || last.role !== "assistant") return ts;
      const parts = [...last.parts];
      const turn: AssistantTurn = { ...last, parts };
      const steps = () => parts.filter((p): p is { kind: "step"; step: ChatStep } => p.kind === "step");
      switch (ev.type) {
        case "text": {
          const tail = parts[parts.length - 1];
          if (tail?.kind === "text") parts[parts.length - 1] = { kind: "text", text: tail.text + ev.text };
          else parts.push({ kind: "text", text: ev.text });
          break;
        }
        case "step":
          parts.push({ kind: "step", step: { tool: ev.tool, input: ev.input, status: "running", started: Date.now() } });
          break;
        case "step_done": {
          const s = steps()[ev.index];
          if (s) {
            const at = parts.indexOf(s);
            parts[at] = { kind: "step", step: { ...s.step, status: "done", output: ev.output, ended: Date.now() } };
          }
          break;
        }
        case "done": turn.status = "done"; turn.usage = ev.usage; break;
        case "stopped": turn.status = "stopped"; break;
        case "error": turn.status = "error"; turn.error = ev.message; break;
        default: return ts;
      }
      return [...ts.slice(0, -1), turn];
    });
  }, []);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || running) return;
    if (text === "/new" || text === "/clear") { setInput(""); void openThread(null); return; }

    setInput("");
    setError(null);
    stick.current = true;
    const now = Date.now();
    setTurns((ts) => [...ts, { role: "user", content: text, at: now }, { role: "assistant", parts: [], at: now, status: "streaming" }]);
    setRunning(true);
    const ctl = new AbortController();
    abort.current = ctl;

    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ text, thread_id: threadId ?? undefined }),
        signal: ctl.signal,
      });
      if (!r.ok || !r.body) {
        const d = (await r.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error ?? `chat ${r.status}`);
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: Event;
          try { ev = JSON.parse(line) as Event; } catch { continue; }
          if (ev.type === "thread") {
            if (ev.id !== threadId) {
              setThreadId(ev.id);
              setCurrentChat(ev.id);
              const u = new URL(window.location.href);
              u.searchParams.set("thread", ev.id);
              window.history.replaceState(null, "", u);
              void loadThreads();
            }
          } else if (ev.type === "step") {
            apply(ev);
            const url = BROWSING_TOOL.test(ev.tool) ? URL_RE.exec(ev.input ?? "")?.[0] : undefined;
            if (url) browser.openUrl(url, "agent");
          } else if (ev.type !== "start") {
            apply(ev);
          }
        }
      }
      // Stream ended without a closing event (connection dropped): don't leave it spinning.
      setTurns((ts) => {
        const last = ts[ts.length - 1];
        return last?.role === "assistant" && last.status === "streaming" ? [...ts.slice(0, -1), { ...last, status: "done" }] : ts;
      });
    } catch (e) {
      if (ctl.signal.aborted) apply({ type: "stopped" });
      else {
        const msg = e instanceof TypeError
          ? "Lost the connection to the Console mid-turn. It may have restarted; send again."
          : (e as Error).message;
        apply({ type: "error", message: msg });
      }
    } finally {
      abort.current = null;
      setRunning(false);
      void loadThreads();
    }
  }, [auth, running, threadId, apply, browser, loadThreads, openThread]);

  const sendRef = useRef(send);
  sendRef.current = send;

  const stop = useCallback(() => abort.current?.abort(), []);

  // ---- scroll: follow the stream unless you scrolled up --------------------

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // ---- composer ------------------------------------------------------------

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [input]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && abort.current) { e.preventDefault(); stop(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stop]);

  const lastUser = [...turns].reverse().find((t): t is Extract<Turn, { role: "user" }> => t.role === "user")?.content;

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); }
    else if (e.key === "ArrowUp" && !input && lastUser) { e.preventDefault(); setInput(lastUser); }
  };

  /** Dictate into the text box with the browser's speech recognition. */
  const dictate = () => {
    if (listening) { rec.current?.stop(); return; }
    const r = makeRecognizer();
    if (!r) { setError("Dictation needs Chrome or Edge. Type instead."); return; }
    rec.current = r;
    const base = input ? `${input.replace(/\s+$/, "")} ` : "";
    let finalText = "";
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript; else interim += res[0].transcript;
      }
      setInput(base + (finalText + interim).trim());
    };
    r.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") setError(`mic: ${e.error}`); };
    r.onend = () => { rec.current = null; setListening(false); box.current?.focus(); };
    setListening(true);
    try { r.start(); } catch (e) { setListening(false); setError((e as Error).message); }
  };
  useEffect(() => () => rec.current?.abort(), []);

  // ---- split drag ------------------------------------------------------------

  const startDrag = (e: React.PointerEvent) => {
    const host = split.current;
    if (!host) return;
    e.preventDefault();
    const rect = host.getBoundingClientRect();
    const move = (ev: PointerEvent) => setPanelW(Math.min(70, Math.max(25, ((rect.right - ev.clientX) / rect.width) * 100)));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); document.body.style.userSelect = ""; };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const openLink = useCallback((url: string) => browser.openUrl(url, "you"), [browser]);

  // ---- render --------------------------------------------------------------

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-0 md:h-[calc(100dvh-3rem)]">
      {/* Threads */}
      {(showThreads || mobileList) && (
        <aside aria-label="Chats" onClick={(e) => { if ((e.target as HTMLElement).closest("button")) setMobileList(false); }}
          className={`${mobileList ? "fixed inset-0 z-40 flex bg-[hsl(var(--background))]" : "hidden"} w-full shrink-0 flex-col border-r border-[hsl(var(--border-default))] md:static md:z-auto md:w-60 md:bg-[hsl(var(--bg-surface))] ${showThreads ? "md:flex" : "md:hidden"}`}>
          <div className="flex items-center gap-1 p-2">
            <button type="button" onClick={() => void openThread(null)} disabled={running}
              className="flex flex-1 items-center gap-2 rounded-md bg-[hsl(var(--accent-base))] px-2.5 py-1.5 text-xs font-medium text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50">
              <Plus className="h-3.5 w-3.5" /> New chat
            </button>
            <button type="button" onClick={() => { setShowThreads(false); setMobileList(false); }} title="Hide chats" aria-label="Hide chats"
              className="rounded-md p-1.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><PanelLeftClose className="h-4 w-4" /></button>
          </div>
          <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {threads.length === 0 && <p className="px-2 py-3 text-xs text-[hsl(var(--fg-dim))]">Your chats show up here.</p>}
            {threads.map((t) => (
              <div key={t.id} className={`group flex items-center rounded-md ${t.id === threadId ? "bg-[hsl(var(--accent-base)/0.10)] text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-elevated))]"}`}>
                <button type="button" onClick={() => void openThread(t.id)} disabled={running} title={t.title}
                  className="min-w-0 flex-1 px-2.5 py-1.5 text-left disabled:cursor-not-allowed">
                  <span className="block truncate text-xs">{t.title}</span>
                  <span className="block font-mono text-[10px] text-[hsl(var(--fg-dim))]">{ago(t.updated)}</span>
                </button>
                <button type="button" onClick={() => void removeThread(t.id)} disabled={running} title="Delete chat" aria-label={`Delete ${t.title}`}
                  className="mr-1 rounded p-1 text-[hsl(var(--fg-dim))] opacity-0 hover:text-[hsl(var(--status-err))] group-hover:opacity-100 focus:opacity-100"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            ))}
          </nav>
        </aside>
      )}

      <div ref={split} className="flex min-w-0 flex-1">
        {/* Conversation */}
        <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col" style={browser.open ? { flexBasis: `${100 - panelW}%` } : undefined}>
          <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[hsl(var(--border-default))] px-3 text-xs">
            <button type="button" onClick={() => { setShowThreads(true); setMobileList(true); }} title="Show chats" aria-label="Show chats"
              className={`rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 ${showThreads ? "md:hidden" : ""}`}><PanelLeftOpen className="h-4 w-4" /></button>
            <span className="min-w-0 flex-1 truncate font-medium">
              {threadId ? threads.find((t) => t.id === threadId)?.title ?? "Chat" : `New chat with ${agent}`}
            </span>
            <button type="button" onClick={() => void openThread(null)} disabled={running} title="New chat" aria-label="New chat"
              className="rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 disabled:opacity-50 md:hidden"><Plus className="h-4 w-4" /></button>
            <button type="button" onClick={() => browser.setOpen(!browser.open)} title={browser.open ? "Hide browser panel" : "Show browser panel"}
              aria-label={browser.open ? "Hide browser panel" : "Show browser panel"} aria-pressed={browser.open}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40">
              {browser.open ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
              {browser.tabs.length > 0 && <span className="font-mono text-[10px]">{browser.tabs.length}</span>}
            </button>
          </header>

          <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6">
              {turns.length === 0 && <Empty agent={agent} onPick={(s) => void send(s)} />}
              {turns.map((t, i) =>
                t.role === "user"
                  ? <UserBubble key={i} text={t.content} />
                  : <AssistantBlock key={i} turn={t} live={running && i === turns.length - 1} agent={agent} onLink={openLink} />,
              )}
              {error && <p className="rounded-md border border-[hsl(var(--status-err)/0.3)] bg-[hsl(var(--status-err-dim))] px-3 py-2 text-xs text-[hsl(var(--status-err))]">{error}</p>}
            </div>
          </div>

          {/* Composer */}
          <form onSubmit={(e) => { e.preventDefault(); void send(input); }} className="shrink-0 px-4 pb-4">
            <div className={`mx-auto flex max-w-3xl items-end gap-1.5 rounded-2xl border bg-[hsl(var(--bg-surface))] p-2 shadow-sm transition-colors ${listening ? "border-red-400/60" : "border-[hsl(var(--border-default))] focus-within:border-[hsl(var(--accent-base)/0.6)] focus-within:shadow-[0_0_0_3px_hsl(var(--accent-base)/0.12)]"}`}>
              <textarea
                ref={box}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                autoFocus
                placeholder={listening ? "Listening…" : running ? `${agent} is working. Esc to stop.` : `Message ${agent}`}
                aria-label={`Message ${agent}`}
                className="max-h-60 min-h-[36px] flex-1 resize-none bg-transparent px-2 py-2 text-sm outline-none placeholder:text-[hsl(var(--fg-dim))]"
              />
              <button type="button" onClick={dictate} title={listening ? "Stop dictation" : "Dictate"} aria-label={listening ? "Stop dictation" : "Dictate"} aria-pressed={listening}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-[hsl(var(--border-default))]/40 ${listening ? "text-red-400" : "text-[hsl(var(--fg-dim))]"}`}>
                <Mic className="h-4 w-4" />
              </button>
              {running ? (
                <button type="button" onClick={stop} title="Stop (Esc)" aria-label="Stop"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--fg-secondary))] text-[hsl(var(--background))]">
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button type="submit" disabled={!input.trim()} title="Send (Enter)" aria-label="Send"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--accent-base))] text-white transition-opacity hover:opacity-90 disabled:bg-[hsl(var(--border-default))] disabled:text-[hsl(var(--fg-dim))]">
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
            <p className="mx-auto mt-1.5 max-w-3xl px-1 text-[10px] text-[hsl(var(--fg-dim))]">
              Enter to send · Shift+Enter for a new line · Esc stops a turn · /new starts a fresh chat
            </p>
          </form>
        </section>

        {/* Browser panel */}
        {browser.open && (
          <>
            <div role="separator" aria-orientation="vertical" aria-label="Resize browser panel" onPointerDown={startDrag}
              className="hidden w-1 shrink-0 cursor-col-resize bg-[hsl(var(--border-default))] hover:bg-[hsl(var(--accent-base)/0.5)] md:block" />
            <div className="fixed inset-0 z-40 md:static md:z-auto md:min-w-0" style={{ flexBasis: `${panelW}%` }}>
              <BrowserPanel b={browser} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---- pieces ------------------------------------------------------------------

function Empty({ agent, onPick }: { agent: string; onPick: (s: string) => void }) {
  const picks: { icon: typeof Globe; title: string; prompt: string }[] = [
    { icon: CalendarCheck, title: "Plan my day", prompt: "What's on my plate today?" },
    { icon: Globe, title: "Check a page", prompt: "Pull up localhost:3000 and tell me what you see" },
    { icon: Search, title: "Research", prompt: "Research my top competitor and cite your sources" },
    { icon: Inbox, title: "Triage inbox", prompt: "Go through my inbox and tell me what needs a reply" },
  ];
  return (
    <div className="py-14 text-center">
      <AgentMark size="lg" />
      <p className="mt-4 text-xl font-semibold tracking-tight">What are we working on?</p>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-[hsl(var(--fg-dim))]">
        Every tool {agent} uses shows up as a step you can open. Pages it visits open in the browser panel.
      </p>
      <div className="mx-auto mt-8 grid max-w-xl gap-2 text-left sm:grid-cols-2">
        {picks.map(({ icon: Icon, title, prompt }) => (
          <button key={prompt} type="button" onClick={() => onPick(prompt)}
            className="group flex items-start gap-3 rounded-xl text-left border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-3 transition-colors hover:border-[hsl(var(--accent-base)/0.4)] hover:bg-[hsl(var(--accent-base)/0.04)]">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[hsl(var(--bg-elevated))] text-[hsl(var(--fg-dim))] transition-colors group-hover:text-[hsl(var(--accent-base))]">
              <Icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-[hsl(var(--fg-primary))]">{title}</span>
              <span className="block text-xs text-[hsl(var(--fg-dim))]">{prompt}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The assistant's mark: the same orb as the sidebar brand. */
function AgentMark({ size = "sm" }: { size?: "sm" | "lg" }) {
  const lg = size === "lg";
  return (
    <span aria-hidden className={`${lg ? "mx-auto h-12 w-12 rounded-2xl" : "h-6 w-6 rounded-lg"} grid shrink-0 place-items-center bg-gradient-to-br from-[hsl(var(--accent-base))] to-[hsl(var(--accent-glow))] shadow-[0_4px_14px_-4px_hsl(var(--accent-base)/0.6)]`}>
      <Orbit className={lg ? "h-6 w-6 text-white" : "h-3.5 w-3.5 text-white"} />
    </span>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[hsl(var(--accent-base)/0.10)] px-3.5 py-2 text-sm text-[hsl(var(--fg-primary))]">{text}</div>
    </div>
  );
}

function AssistantBlock({ turn, live, agent, onLink }: { turn: AssistantTurn; live: boolean; agent: string; onLink: (u: string) => void }) {
  // A saved turn still marked streaming that this page isn't reading was cut off (Console restart, closed tab).
  const streaming = turn.status === "streaming" && live;
  const cutOff = turn.status === "streaming" && !live;
  const empty = turn.parts.length === 0;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <AgentMark />
        <span className="text-xs font-medium text-[hsl(var(--fg-secondary))]">{agent}</span>
      </div>
      {groupParts(turn.parts).map((g) =>
        g.kind === "text"
          ? <Markdown key={g.at} text={g.text} onLink={onLink} />
          : (
            // A run of back-to-back tool calls reads as one list instead of a stack of cards.
            <div key={g.at} className="dense divide-y divide-[hsl(var(--border-default))] overflow-hidden rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))]">
              {g.steps.map((s, j) => <StepRow key={j} step={live ? s : { ...s, status: "done" }} onLink={onLink} />)}
            </div>
          ),
      )}
      {streaming && empty && (
        <p className="flex items-center gap-2 text-xs text-[hsl(var(--fg-dim))]"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {agent} is thinking…</p>
      )}
      {streaming && !empty && <span aria-hidden className="h-3 w-1.5 animate-pulse bg-[hsl(var(--accent-base))]" />}
      {cutOff && <p className="text-xs text-[hsl(var(--fg-dim))]">This turn was cut off before it finished.</p>}
      {turn.status === "stopped" && <p className="text-xs text-[hsl(var(--fg-dim))]">Stopped.</p>}
      {turn.status === "error" && <p className="rounded-md border border-[hsl(var(--status-err)/0.3)] bg-[hsl(var(--status-err-dim))] px-3 py-2 text-xs text-[hsl(var(--status-err))]">{turn.error ?? "Something went wrong."}</p>}
    </div>
  );
}

function StepRow({ step, onLink }: { step: ChatStep; onLink: (u: string) => void }) {
  const [open, setOpen] = useState(false);
  const running = step.status === "running";
  const url = URL_RE.exec(step.input ?? "")?.[0] ?? URL_RE.exec(step.output ?? "")?.[0];
  const secs = step.ended ? ((step.ended - step.started) / 1000).toFixed(1) : null;
  const summary = oneLine(step.input);
  return (
    <div className="text-xs">
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <ChevronRight className={`h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))] transition-transform ${open ? "rotate-90" : ""}`} />
          {running ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--status-warn))]" /> : <Check className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--status-ok))]" />}
          <Wrench className="h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))]" />
          <span className="shrink-0 font-mono font-medium">{step.tool}</span>
          {summary && <span className="min-w-0 truncate font-mono text-[hsl(var(--fg-dim))]">{summary}</span>}
        </button>
        {url && (
          <button type="button" onClick={() => onLink(url)} title={`Open ${url} in the browser panel`} aria-label="Open in browser panel"
            className="shrink-0 rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--accent-base))]"><Globe className="h-3.5 w-3.5" /></button>
        )}
        <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--fg-dim))]">{running ? "running" : secs ? `${secs}s` : "done"}</span>
      </div>
      {open && (
        <div className="space-y-2 border-t border-[hsl(var(--border-default))] px-2.5 py-2">
          <Io label="Input" text={step.input} />
          <Io label="Result" text={running ? undefined : step.output} placeholder={running ? "Still running…" : "No result preview."} />
        </div>
      )}
    </div>
  );
}

function Io({ label, text, placeholder = "None." }: { label: string; text?: string; placeholder?: string }) {
  return (
    <div>
      <p className="mb-0.5 font-mono text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">{label}</p>
      {text
        ? <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-[hsl(var(--border-default))]/25 p-2 font-mono text-[11px] leading-relaxed">{text}</pre>
        : <p className="text-[hsl(var(--fg-dim))]">{placeholder}</p>}
    </div>
  );
}

type PartGroup = { kind: "text"; text: string; at: number } | { kind: "steps"; steps: ChatStep[]; at: number };

/** Merge consecutive step parts so they render as one list. */
function groupParts(parts: ChatPart[]): PartGroup[] {
  const out: PartGroup[] = [];
  parts.forEach((p, i) => {
    const last = out[out.length - 1];
    if (p.kind === "text") out.push({ kind: "text", text: p.text, at: i });
    else if (last?.kind === "steps") last.steps.push(p.step);
    else out.push({ kind: "steps", steps: [p.step], at: i });
  });
  return out;
}

function oneLine(s?: string): string {
  return (s ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

