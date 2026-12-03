"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp, AudioLines, CalendarCheck, Check, CheckCircle2, ChevronRight, CircleDashed, CircleSlash, Film, Globe, ImagePlus, Inbox, Loader2, Mic, Orbit, ListChecks, PanelLeftClose, PanelLeftOpen,
  PanelRightClose, PanelRightOpen, Plus, Search, Sparkles, Square, Trash2, Volume2, VolumeX, Wrench, X, GraduationCap, BookOpen, Layers, ShieldAlert,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useLearning, hostOf } from "./use-learning";
import { LearnBar, LearnEmpty, LiveThoughts, ReaderView, SaveNoteButton } from "./learn-station";
import { useWatch } from "./use-watch";
import { TasksPanel } from "./tasks-panel";
import { askNotify, runWatch, useRuns } from "@/lib/run-watch";

/** A turn this page follows. `detached` means we stopped watching on purpose; the turn keeps going. */
type Ctl = AbortController & { detached?: boolean };
import { findSkills, type FindableSkill } from "@/lib/skill-finder";
import { isHousekeeping, isPlanStep, planFrom, planProgress, stepsByPlanItem, stepsSummary, stepFailed, stepDetail, stepDoing, stepLabel, type PlanItem } from "@/lib/chat-steps";
import { Markdown } from "./markdown";
import { FromLabel, WorkingStrip, linkProjects, setRefToken, useRefs } from "./ref-chip";
import { BrowserPanel, useBrowser } from "./browser-panel";
import { useReplyVoice } from "./use-reply-voice";
import { useTalkMode } from "./use-talk-mode";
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
  | { type: "error"; message: string }
  | Approval
  | { type: "approval_done"; request_id?: string; choice?: string };

/** A command the assistant is waiting to run, until you answer (or Hermes gives up). */
type Approval = { type: "approval"; request_id?: string; command?: string; description?: string; choices: string[]; expires: number };

// Tool calls that visit a page: their URL opens as an assistant tab in the browser panel.
const BROWSING_TOOL = /browser|navigate|visit|open_?url|goto|web_?extract|fetch|scrape|crawl|screenshot/i;
const URL_RE = /https?:\/\/[^\s"'<>)\]}]+/;

const PANEL_KEY = "aos.chat.panel";

type Attachment = { key: string; name: string; kind: "image" | "video"; preview: string; status: "uploading" | "ready" | "error"; id?: string; path?: string };
const ATTACH_NOTE = "(Open the attached files from the paths above with your tools, vision for images, before you answer.)";
const ATTACH_RE = /^\[Attached (image|video) #([\w-]+): (.+)\]$/;
const SLASH_COMMANDS = [{ cmd: "/new", what: "Start a fresh chat" }];
/** Learning Station messages note the page that was open: "[Reading: https://…]". */
const READING_RE = /^\[Reading: (https?:\/\/\S+)\]$/;

export function ChatApp({ token, agent, skills = [] }: { token: string; agent: string; skills?: FindableSkill[] }) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  useEffect(() => { setRefToken(token); }, [token]);
  const browser = useBrowser(token);
  const activeUrl = browser.tabs.find((t) => t.id === browser.active)?.url ?? null;
  // Learning Station: the assistant reads the page you have open, and notes go to Memory.
  const learning = useLearning(token, activeUrl);
  const params = useSearchParams();
  // Replies are read aloud in the assistant's voice; speakAt marks the reply this page is reading.
  const voice = useReplyVoice(token);
  const beginVoice = voice.begin;
  const speakAt = useRef<number | null>(null);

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
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dropHint, setDropHint] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [slashSel, setSlashSel] = useState(0);
  const attRef = useRef<Attachment[]>([]);
  attRef.current = attachments;
  const fileInput = useRef<HTMLInputElement | null>(null);

  const abort = useRef<Ctl | null>(null);
  /** The chat on screen, for callbacks that outlive a render. */
  const viewThread = useRef<string | null>(null);
  const threadIdRef = useRef<string | null>(null);
  threadIdRef.current = threadId;
  const [notice, setNotice] = useState<string | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const runs = useRuns(token);
  // A project task finishing sends a report to the lead chat: if that's the chat on screen, show it.
  const projectDone = runs.runs.filter((r) => r.project && r.status !== "running").map((r) => r.thread_id + r.status).join();
  const firstDone = useRef(true);
  useEffect(() => {
    if (firstDone.current) { firstDone.current = false; return; }
    const id = viewThread.current;
    if (!id || abort.current) return;
    void fetch(`/api/chat/threads/${id}`, { headers: auth }).then(async (r) => {
      if (!r.ok || viewThread.current !== id || abort.current) return;
      const t = (await r.json()) as ChatThread;
      setTurns((ts) => (t.turns.length > ts.length ? t.turns : ts));
    }).catch(() => {});
    void loadThreads();
  }, [projectDone]); // eslint-disable-line react-hooks/exhaustive-deps
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const rec = useRef<Rec | null>(null);
  const split = useRef<HTMLDivElement | null>(null);

  // Learning Station: watch along (a video's transcript, or a screen you share) and share thoughts.
  const watch = useWatch(token, {
    videoUrl: () => (learning.page?.video ? learning.page.url : null),
    videoAt: () => learning.videoAt.current,
    title: () => learning.page?.data?.title ?? null,
    speak: (t) => { if (!abort.current && !voice.speaking) voice.readAloud(t); },
    busy: () => !!abort.current || voice.speaking,
  });
  const stopWatch = watch.stop;
  useEffect(() => { if (!learning.on) stopWatch(); }, [learning.on, stopWatch]);

  // Tell the system banner not to reload the page onto a new Console build
  // while a turn runs, an approval waits, talk/voice is on, or a draft is typed.
  const busyNow = running || !!approval || !!input.trim() || voice.speaking;
  useEffect(() => {
    const el = document.documentElement;
    if (busyNow) el.dataset.aosBusy = "1"; else delete el.dataset.aosBusy;
    return () => { delete el.dataset.aosBusy; };
  }, [busyNow]);

  // ---- threads -------------------------------------------------------------

  const loadThreads = useCallback(async () => {
    try {
      const r = await fetch("/api/chat/threads?project=none", { headers: auth });
      if (r.ok) setThreads(((await r.json()) as { threads: ChatSummary[] }).threads);
    } catch { /* list stays as is */ }
  }, [auth]);

  const openThread = useCallback(async (id: string | null, quiet = false) => {
    // Switching chats while one is working: it keeps going on the server (see Tasks).
    if (abort.current) detachRef.current();
    viewThread.current = id;
    runWatch.thread = id; // the chat on screen: no heads-up for a reply you're looking at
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
      if (viewThread.current !== id) return; // you clicked another chat meanwhile
      stick.current = true;
      setTurns(t.turns);
      // Still working on the last message: catch up and follow it live.
      const last = t.turns[t.turns.length - 1];
      if (last?.role === "assistant" && last.status === "streaming") void attachRef.current(id);
    } catch (e) {
      setError((e as Error).message);
      setTurns([]);
    }
  }, [auth]);

  const openThreadRef = useRef(openThread);
  openThreadRef.current = openThread;
  const detachRef = useRef<() => void>(() => {});
  /** What you last asked here, so a "play …" request can put the video in the player. */
  const lastAsk = useRef("");

  // "Open" on a finished-task heads-up (components/task-notifier.tsx) while you're already in Chat.
  useEffect(() => {
    const on = (e: globalThis.Event) => { const id = (e as CustomEvent<string>).detail; if (id) void openThreadRef.current(id); };
    window.addEventListener("aos:open-thread", on);
    return () => { window.removeEventListener("aos:open-thread", on); runWatch.thread = null; };
  }, []);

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
    if (here.searchParams.has("attach")) {
      // "Send a photo to Chat" from Tools or Ctrl K: show the drop zone in a fresh chat.
      here.searchParams.delete("attach");
      window.history.replaceState(null, "", here);
      setDropHint(true);
    }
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
        case "error":
        turn.status = "error"; turn.error = ev.message;
        window.dispatchEvent(new Event("aos:health")); // the system banner re-checks and shows the cause
        break;
        default: return ts;
      }
      return [...ts.slice(0, -1), turn];
    });
  }, []);

  const send = useCallback(async (raw: string) => {
    const typed = raw.trim();
    const files = attRef.current;
    if (running) return;
    if (typed === "/new" || typed === "/clear") { setInput(""); void openThread(null); return; }
    if (files.some((a) => a.status === "uploading")) { setError("One moment: a file is still uploading."); return; }
    const ready = files.filter((a) => a.status === "ready");
    if (!typed && !ready.length) return;
    // Files go along as their path on this machine, so Hermes can open them with its own tools.
    const base = ready.length
      ? [typed || (ready.length > 1 ? "What's in these?" : "What's in this?"), ...ready.map((a) => `[Attached ${a.kind} #${a.id}: ${a.path}]`), ATTACH_NOTE].join("\n")
      : typed;
    // In the Learning Station the page you have open goes along, so the assistant reads what you read.
    const learn = learning.on ? { url: activeUrl ?? undefined, at: learning.videoAt.current ?? undefined } : undefined;
    const text = learn?.url ? `${base}\n[Reading: ${learn.url}]` : base;
    setAttachments([]);
    setDropHint(false);

    setInput("");
    setError(null);
    stick.current = true;
    const now = Date.now();
    setTurns((ts) => [...ts, { role: "user", content: text, at: now }, { role: "assistant", parts: [], at: now, status: "streaming" }]);
    speakAt.current = now;
    beginVoice();
    const ctl: Ctl = new AbortController();
    lastAsk.current = typed;
    await watchRun(ctl, () => fetch("/api/chat", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ text, thread_id: threadId ?? undefined, learn }),
      signal: ctl.signal,
    }));
  }, [auth, running, threadId, openThread, beginVoice, learning, activeUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Follow a turn that runs on the server: read its events into the open chat.
   * The turn doesn't depend on this page. Leaving the chat only detaches.
   */
  const watchRun = async (ctl: Ctl, open: () => Promise<Response>) => {
    setRunning(true);
    abort.current = ctl;
    try {
      const r = await open();
      if (!r.ok || !r.body) {
        const d = (await r.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error ?? `chat ${r.status}`);
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let said = "";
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
            viewThread.current = ev.id;
            runWatch.thread = ev.id;
            if (ev.id !== threadIdRef.current) {
              setThreadId(ev.id);
              setCurrentChat(ev.id);
              const u = new URL(window.location.href);
              u.searchParams.set("thread", ev.id);
              window.history.replaceState(null, "", u);
              void loadThreads();
            }
          } else if (ev.type === "step") {
            apply(ev);
            // Its own browser: watch it live. Page readers (web_extract and the like): open the page as a tab.
            if (/^browser_/.test(ev.tool) && !/^browser_vault/.test(ev.tool)) browser.showScreen();
            else {
              const url = BROWSING_TOOL.test(ev.tool) ? URL_RE.exec(ev.input ?? "")?.[0] : undefined;
              if (url) browser.openUrl(url, "agent");
            }
          } else if (ev.type === "approval") {
            setApproval(ev);
            approvalAlert(ev, agent);
          } else if (ev.type === "approval_done") {
            setApproval((a) => (!a || !ev.request_id || a.request_id === ev.request_id ? null : a));
          } else if (ev.type !== "start") {
            apply(ev);
            if (ev.type === "text") said += ev.text;
            // "Play / put on / watch …": the video goes in the player beside the chat, where you can hear it.
            if (ev.type === "done" && /\b(play|put on|watch|show me)\b/i.test(lastAsk.current)) {
              const video = said.match(/https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s)\]"'<>]*v=|live\/|shorts\/)|youtu\.be\/)[\w-]{6,}[^\s)\]"'<>]*/)?.[0];
              if (video) browser.openUrl(video, "agent");
            }
          }
        }
      }
      // Stream ended without a closing event (connection dropped): don't leave it spinning.
      setTurns((ts) => {
        const last = ts[ts.length - 1];
        return last?.role === "assistant" && last.status === "streaming" ? [...ts.slice(0, -1), { ...last, status: "done" }] : ts;
      });
    } catch (e) {
      // Detached on purpose (another chat, moved to the background): the turn carries on without this page.
      if (ctl.detached) { /* nothing to show */ }
      else if (ctl.signal.aborted) apply({ type: "stopped" });
      else {
        const msg = e instanceof TypeError
          ? "Lost the connection to the Console. Your request is still running on it; reopen this chat to catch up."
          : (e as Error).message;
        apply({ type: "error", message: msg });
      }
    } finally {
      if (abort.current === ctl) { abort.current = null; setRunning(false); setApproval(null); }
      void loadThreads();
      void runs.refresh();
    }
  };

  const sendRef = useRef(send);
  sendRef.current = send;

  /** Stop following the turn in the open chat; it keeps running on the server. */
  const detach = useCallback(() => {
    const ctl = abort.current;
    if (!ctl) return;
    ctl.detached = true;
    abort.current = null;
    setRunning(false);
    setApproval(null);
    speakAt.current = null;
    ctl.abort();
  }, []);
  detachRef.current = detach;

  /** Catch up with a turn still running in this chat (after a reload, or coming back to it). */
  const attach = useCallback(async (id: string) => {
    const ctl: Ctl = new AbortController();
    const r = await fetch(`/api/chat/runs/${id}`, { headers: auth, signal: ctl.signal }).catch(() => null);
    if (!r || !r.ok || viewThread.current !== id) { r?.body?.cancel().catch(() => {}); return; }
    // The saved copy of the reply is a few seconds old: rebuild it from the replayed events.
    setTurns((ts) => {
      const last = ts[ts.length - 1];
      const fresh: AssistantTurn = { role: "assistant", parts: [], at: last?.at ?? Date.now(), status: "streaming" };
      return last?.role === "assistant" ? [...ts.slice(0, -1), fresh] : [...ts, fresh];
    });
    speakAt.current = null; // don't read out what was already said
    await watchRun(ctl, async () => r);
  }, [auth]); // eslint-disable-line react-hooks/exhaustive-deps
  const attachRef = useRef(attach);
  attachRef.current = attach;

  /**
   * Run in the background: start a new chat with this request and leave it
   * to it. You stay where you are and can keep talking.
   */
  const sendBackground = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    askNotify();
    setInput("");
    setError(null);
    try {
      const ctl = new AbortController();
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ text, background: true }),
        signal: ctl.signal,
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `chat ${r.status}`);
      ctl.abort(); // only needed to know it started
      setNotice(`Started in the background: “${text.length > 60 ? `${text.slice(0, 57)}…` : text}”. Keep talking; you'll hear when it's done.`);
      void loadThreads();
      void runs.refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [auth, loadThreads]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Keep the turn in this chat going as a background task, and open a fresh chat to keep talking. */
  const moveToBackground = useCallback(() => {
    const id = viewThread.current;
    if (!id) return;
    askNotify();
    void fetch(`/api/chat/runs/${id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ background: true }) });
    detach();
    voice.stop();
    setNotice("That keeps going in the background. You'll hear when it's done.");
    void openThreadRef.current(null);
    void runs.refresh();
  }, [auth, detach, voice]); // eslint-disable-line react-hooks/exhaustive-deps

  // Talk mode: hands-free conversation. Speak, pause, and it sends; the reply is read aloud, then it listens again.
  const talk = useTalkMode({
    busy: running || voice.speaking || listening,
    typing: !!input.trim(),
    send: (t) => void sendRef.current(t),
    onError: setError,
  });
  const talkToggle = talk.toggle;

  // ---- Learning Station ------------------------------------------------------

  const setLearnOn = learning.setOn;
  const setBrowserOpen = browser.setOpen;
  const openTab = browser.openUrl;
  const enterLearn = useCallback((url?: string | null) => {
    setLearnOn(true);
    setBrowserOpen(true);
    setPanelW((w) => Math.max(w, 55));
    if (url) openTab(url, "you");
  }, [setLearnOn, setBrowserOpen, openTab]);

  // Opened from the sidebar or Ctrl K: /chat?learn=1 (optionally &url=…).
  const learnParam = params.get("learn");
  const learnHandled = useRef(false);
  useEffect(() => {
    if (!learnParam) { learnHandled.current = false; return; }
    if (learnHandled.current) return;
    learnHandled.current = true;
    const here = new URL(window.location.href);
    const url = here.searchParams.get("url");
    here.searchParams.delete("learn");
    here.searchParams.delete("url");
    window.history.replaceState(null, "", here);
    enterLearn(url);
  }, [learnParam, enterLearn]);

  // Remembered from last time: the station keeps the browser panel open.
  useEffect(() => { if (learning.on) setBrowserOpen(true); }, [learning.on, setBrowserOpen]);

  /** A passage from the Reader: send it with a prompt, or put it in the box to ask your own question. */
  const askAbout = useCallback((quote: string, prompt?: string) => {
    const q = quote.split("\n").map((l) => `> ${l}`).join("\n");
    if (prompt) { void sendRef.current(`${q}\n\n${prompt}`); return; }
    setInput(`${q}\n\n`);
    setTimeout(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 0);
  }, []);

  const noteTitle = learning.page?.data?.title.replace(/\s+[-|–—]\s+[^-|–—]+$/, "") ?? (activeUrl ? hostOf(activeUrl) : "Learning");

  // Stop asks the server to end the turn (leaving the page no longer does); the stream then closes itself.
  const stop = useCallback(() => {
    const ctl = abort.current;
    if (!ctl) return;
    const id = viewThread.current;
    if (!id) { ctl.abort(); return; }
    void fetch("/api/chat/stop", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ thread_id: id }) })
      .catch(() => {})
      .finally(() => setTimeout(() => { if (abort.current === ctl) ctl.abort(); }, 4000));
  }, [auth]);

  /** Answer the pending approval: the blocked tool call carries on (or is refused). */
  const answer = useCallback(async (choice: string) => {
    const a = approval;
    const id = viewThread.current;
    if (!a || !id) return;
    setApproval(null);
    try {
      const r = await fetch("/api/chat/approve", {
        method: "POST", headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ thread_id: id, choice, request_id: a.request_id }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !d.ok) { setApproval(a); setError(d.error ?? `Couldn't send your answer (${r.status}).`); }
    } catch (e) { setApproval(a); setError((e as Error).message); }
  }, [approval, auth]);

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
      if (e.altKey && (e.key === "t" || e.key === "T")) { e.preventDefault(); talkToggle(); }
      else if (e.key === "Escape" && abort.current) { e.preventDefault(); stop(); voice.stop(); }
      else if (e.key === "Escape" && voice.speaking) { e.preventDefault(); voice.stop(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stop, voice, talkToggle]);

  // ---- voice: read the reply aloud as it streams ---------------------------

  const { feed: feedVoice, stop: stopVoice } = voice;
  useEffect(() => {
    const last = turns[turns.length - 1];
    if (!last || last.role !== "assistant" || last.at !== speakAt.current) return;
    if (last.status === "stopped" || last.status === "error") { speakAt.current = null; if (last.status === "stopped") stopVoice(); return; }
    const text = last.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n");
    const final = last.status !== "streaming";
    feedVoice(text, final);
    if (final) speakAt.current = null;
  }, [turns, feedVoice, stopVoice]);

  const lastUser = [...turns].reverse().find((t): t is Extract<Turn, { role: "user" }> => t.role === "user")?.content;

  // ---- attachments: pick, paste or drop a photo or video ------------------

  const addFiles = useCallback((list: FileList | File[]) => {
    const files = [...list].filter((f) => /^(image|video)\//.test(f.type));
    if (!files.length) { setError("Only photos and videos can go into Chat for now."); return; }
    setDropHint(false);
    for (const f of files) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const kind = f.type.startsWith("video/") ? "video" : "image";
      const name = f.name && f.name !== "image.png" ? f.name : `pasted-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`;
      setAttachments((as) => [...as, { key, name, kind, preview: URL.createObjectURL(f), status: "uploading" }]);
      const form = new FormData();
      form.append("file", f, name);
      void fetch("/api/media", { method: "POST", headers: auth, body: form })
        .then(async (r) => {
          const d = (await r.json().catch(() => ({}))) as { item?: { id: string }; path?: string; error?: string };
          if (!r.ok || !d.item || !d.path) throw new Error(d.error ?? `upload ${r.status}`);
          setAttachments((as) => as.map((a) => (a.key === key ? { ...a, status: "ready", id: d.item!.id, path: d.path } : a)));
        })
        .catch((e: Error) => {
          setAttachments((as) => as.map((a) => (a.key === key ? { ...a, status: "error" } : a)));
          setError(`Couldn't upload ${name}: ${e.message}`);
        });
    }
    box.current?.focus();
  }, [auth]);

  const removeAttachment = (key: string) =>
    setAttachments((as) => { const a = as.find((x) => x.key === key); if (a) URL.revokeObjectURL(a.preview); return as.filter((x) => x.key !== key); });

  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (files.some((f) => f.type.startsWith("image/"))) { e.preventDefault(); addFiles(files); }
  };

  // ---- "/" opens a skill picker in the text box -----------------------------

  const slashQuery = /^\/(\S*)$/.exec(input)?.[1];
  const slashItems = useMemo(() => {
    if (slashQuery === undefined) return [];
    const cmds = SLASH_COMMANDS.filter((c) => c.cmd.slice(1).startsWith(slashQuery.toLowerCase()))
      .map((c) => ({ key: c.cmd, label: c.cmd, what: c.what, skill: null as string | null }));
    const found = slashQuery ? findSkills(skills, slashQuery.replace(/[-_]/g, " ")) : [];
    const seen = new Set<string>();
    const hits = found.filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true))).slice(0, 7)
      .map((s) => ({ key: `${s.suite}/${s.name}`, label: s.name, what: s.description, skill: s.name }));
    return [...cmds, ...hits];
  }, [slashQuery, skills]);
  useEffect(() => setSlashSel(0), [slashQuery]);

  const pickSlash = (i: number) => {
    const it = slashItems[i];
    if (!it) return;
    if (!it.skill) { void send(it.label); return; }
    setInput(`Use your ${it.skill} skill to `);
    box.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashItems.length && !e.nativeEvent.isComposing) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSlashSel((s) => (s + 1) % slashItems.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setSlashSel((s) => (s - 1 + slashItems.length) % slashItems.length); return; }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") { e.preventDefault(); pickSlash(slashSel); return; }
      if (e.key === "Escape") { e.preventDefault(); setInput(""); return; }
    }
    // Ctrl+Enter: run it as a background task and keep talking here.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void sendBackground(input); }
    else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (running && input.trim()) setNotice(`${agent} is still on your last message here. Ctrl+Enter sends this as a background task, or click Background below to move that one aside.`);
      else void send(input);
    }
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
            <button type="button" onClick={() => void openThread(null)}
              className="flex flex-1 items-center gap-2 rounded-md bg-[hsl(var(--accent-base))] px-2.5 py-1.5 text-xs font-medium text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50">
              <Plus className="h-3.5 w-3.5" /> New chat
            </button>
            <button type="button" onClick={() => { setShowThreads(false); setMobileList(false); }} title="Hide chats" aria-label="Hide chats"
              className="rounded-md p-1.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40"><PanelLeftClose className="h-4 w-4" /></button>
          </div>
          <TasksPanel runs={runs.runs} agent={agent} current={running ? threadId : null}
            onOpen={(id) => {
              // A project's chat opens in its project, with its own folder and memory.
              const p = runs.runs.find((r) => r.thread_id === id)?.project;
              if (p) window.location.assign(`/projects?project=${encodeURIComponent(p)}&thread=${encodeURIComponent(id)}`);
              else void openThread(id);
            }}
            onStop={(id) => void fetch("/api/chat/stop", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ thread_id: id }) }).then(() => runs.refresh())} />
          <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {threads.length === 0 && <p className="px-2 py-3 text-xs text-[hsl(var(--fg-dim))]">Your chats show up here.</p>}
            {threads.map((t) => (
              <div key={t.id} className={`group flex items-center rounded-md ${t.id === threadId ? "bg-[hsl(var(--accent-base)/0.10)] text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--bg-elevated))]"}`}>
                <button type="button" onClick={() => void openThread(t.id)} title={t.title}
                  className="min-w-0 flex-1 px-2.5 py-1.5 text-left">
                  <span className="flex items-center gap-1.5 truncate text-xs">
                    {runs.runs.some((r) => r.thread_id === t.id && r.status === "running") && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[hsl(var(--accent-base))]" aria-label="Working" />}
                    <span className="truncate">{t.title}</span>
                  </span>
                  <span className="block font-mono text-[10px] text-[hsl(var(--fg-dim))]">{ago(t.updated)}</span>
                </button>
                <button type="button" onClick={() => void removeThread(t.id)} title="Delete chat" aria-label={`Delete ${t.title}`}
                  className="mr-1 rounded p-1 text-[hsl(var(--fg-dim))] opacity-0 hover:text-[hsl(var(--status-err))] group-hover:opacity-100 focus:opacity-100"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            ))}
          </nav>
        </aside>
      )}

      <div ref={split} className="flex min-w-0 flex-1">
        {/* Conversation */}
        <section aria-label="Conversation" className="relative flex min-w-0 flex-1 flex-col" style={browser.open ? { flexBasis: `${100 - panelW}%` } : undefined}
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
          onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); } }}>
          {dragging && (
            <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[hsl(var(--accent-base))] bg-[hsl(var(--bg-page)/0.85)] text-sm backdrop-blur-sm">
              <ImagePlus className="h-8 w-8 text-[hsl(var(--accent-base))]" />
              <span className="font-medium">Drop to add it to your message</span>
            </div>
          )}
          <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[hsl(var(--border-default))] px-3 text-xs">
            <button type="button" onClick={() => { setShowThreads(true); setMobileList(true); }} title="Show chats" aria-label="Show chats"
              className={`rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 ${showThreads ? "md:hidden" : ""}`}><PanelLeftOpen className="h-4 w-4" /></button>
            <span className="min-w-0 flex-1 truncate font-medium">
              {threadId ? threads.find((t) => t.id === threadId)?.title ?? "Chat" : `New chat with ${agent}`}
            </span>
            {(() => {
              const working = runs.runs.filter((r) => r.status === "running" && r.thread_id !== threadId).length;
              return working > 0 && !showThreads ? (
                <button type="button" onClick={() => setShowThreads(true)} title="Show what's running"
                  className="flex items-center gap-1 rounded-md bg-[hsl(var(--accent-base)/0.10)] px-1.5 py-1 text-[11px] text-[hsl(var(--accent-base))]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> {working} {working === 1 ? "task" : "tasks"} running
                </button>
              ) : null;
            })()}
            <button type="button" onClick={() => void openThread(null)} title="New chat" aria-label="New chat"
              className="rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 disabled:opacity-50 md:hidden"><Plus className="h-4 w-4" /></button>
            <button type="button" onClick={() => { if (!talk.on && !voice.enabled) voice.toggle(); talk.toggle(); }} aria-pressed={talk.on}
              title={talk.on ? `Talk mode on: just speak to ${agent}. Click to stop (Alt+T).` : `Talk to ${agent} hands-free (Alt+T)`}
              aria-label={talk.on ? "Turn talk mode off" : "Turn talk mode on"}
              className={`flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-[hsl(var(--border-default))]/40 ${talk.on ? "bg-red-400/10 text-red-400" : "text-[hsl(var(--fg-dim))]"}`}>
              <AudioLines className={`h-4 w-4 ${talk.listening ? "animate-pulse" : ""}`} />
              <span className="hidden text-[11px] sm:inline">{talk.on ? "Talking" : "Talk"}</span>
            </button>
            <button type="button" onClick={voice.toggle} aria-pressed={voice.enabled}
              title={voice.enabled ? `${agent} reads replies aloud. Click to mute.` : `Muted. Click to have ${agent} read replies aloud.`}
              aria-label={voice.enabled ? "Mute spoken replies" : "Turn on spoken replies"}
              className={`flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-[hsl(var(--border-default))]/40 ${voice.enabled ? "text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))]"}`}>
              {voice.enabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              <span className="hidden text-[11px] sm:inline">{voice.enabled ? "Voice on" : "Voice off"}</span>
            </button>
            <button type="button" onClick={() => (learning.on ? learning.setOn(false) : enterLearn())} aria-pressed={learning.on}
              title={learning.on ? "Leave the Learning Station" : `Learning Station: browse and learn with ${agent}`}
              aria-label={learning.on ? "Leave the Learning Station" : "Open the Learning Station"}
              className={`flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-[hsl(var(--border-default))]/40 ${learning.on ? "bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--accent-base))]" : "text-[hsl(var(--fg-dim))]"}`}>
              <GraduationCap className="h-4 w-4" />
              <span className="hidden text-[11px] sm:inline">Learn</span>
            </button>
            <button type="button" onClick={() => browser.setOpen(!browser.open)} title={browser.open ? "Hide browser panel" : "Show browser panel"}
              aria-label={browser.open ? "Hide browser panel" : "Show browser panel"} aria-pressed={browser.open}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40">
              {browser.open ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
              {browser.tabs.length > 0 && <span className="font-mono text-[10px]">{browser.tabs.length}</span>}
            </button>
          </header>
          {learning.on && (
            <LearnBar learning={learning} watch={watch} agent={agent} running={running} onPrompt={(p) => void send(p)}
              onOpen={(u) => browser.openUrl(u, "you")} onExit={() => learning.setOn(false)} />
          )}

          <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6">
              {turns.length === 0 && (learning.on
                ? <LearnEmpty agent={agent} onPick={(s) => void send(s)} onTopic={(t) => { learning.setTopic(t); browser.openUrl(t, "you"); }} />
                : <Empty agent={agent} onPick={(s) => void send(s)} onLearn={() => enterLearn()} />)}
              {turns.map((t, i) =>
                t.role === "user"
                  ? <UserBubble key={i} text={t.content} token={token} onLink={openLink} />
                  : <AssistantBlock key={i} turn={t} live={running && i === turns.length - 1} agent={agent} onLink={openLink} onSpeak={voice.readAloud}
                      onSave={learning.on ? (text) => learning.save(`Notes: ${noteTitle}`, text) : undefined} />,
              )}
              {error && <p className="rounded-md border border-[hsl(var(--status-err)/0.3)] bg-[hsl(var(--status-err-dim))] px-3 py-2 text-xs text-[hsl(var(--status-err))]">{error}</p>}
            </div>
          </div>

          {/* Composer */}
          <form onSubmit={(e) => { e.preventDefault(); void send(input); }} className="relative shrink-0 px-4 pb-4">
            <input ref={fileInput} type="file" accept="image/*,video/*" multiple hidden
              onChange={(e) => { if (e.target.files?.length) addFiles(e.target.files); e.target.value = ""; }} />

            {dropHint && attachments.length === 0 && (
              <button type="button" onClick={() => fileInput.current?.click()}
                className="mx-auto mb-2 flex w-full max-w-3xl flex-col items-center gap-1 rounded-2xl border-2 border-dashed border-[hsl(var(--accent-base)/0.5)] bg-[hsl(var(--accent-base)/0.06)] px-4 py-6 text-sm text-[hsl(var(--fg-secondary))] transition-colors hover:bg-[hsl(var(--accent-base)/0.12)]">
                <ImagePlus className="h-6 w-6 text-[hsl(var(--accent-base))]" />
                <span className="font-medium text-[hsl(var(--fg-primary))]">Click to pick a photo or video</span>
                <span className="text-xs text-[hsl(var(--fg-dim))]">or drop it anywhere on this page, or paste it into the box</span>
              </button>
            )}

            {learning.on && (
              <LiveThoughts watch={watch} agent={agent} onSeek={(t) => learning.seekRef.current?.(t)}
                onAsk={(t) => { setInput(`About your thought: "${t}"\n\n`); setTimeout(() => box.current?.focus(), 0); }} />
            )}
            {talk.on && !running && !voice.speaking && (
              <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2.5 rounded-xl border border-red-400/40 bg-[hsl(var(--bg-page))] px-3 py-2 text-xs shadow-lg" aria-live="polite">
                <span className={`h-2 w-2 shrink-0 rounded-full bg-red-400 ${talk.listening ? "animate-pulse" : "opacity-40"}`} />
                <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-secondary))]">
                  {talk.heard ? <>“{talk.heard}”</> : talk.listening ? `Listening. Just talk to ${agent}.` : input.trim() ? "Paused while you type." : "Mic warming up…"}
                </span>
                <button type="button" onClick={talk.toggle} className="dense shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                  End talk <kbd className="font-mono text-[10px]">Alt T</kbd>
                </button>
              </div>
            )}
            {notice && (
              <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-3 py-2 text-xs text-[hsl(var(--fg-secondary))] shadow-lg" role="status">
                <Layers className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
                <span className="min-w-0 flex-1">{notice}</span>
                <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="dense rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-3 w-3" /></button>
              </div>
            )}
            {running && approval && <ApprovalCard approval={approval} agent={agent} onAnswer={(c) => void answer(c)} />}
            {!learning.on && <WorkingStrip />}
            {running && <NowBar turn={turns[turns.length - 1]} agent={agent} onStop={() => { stop(); voice.stop(); }} onBackground={moveToBackground} />}
            {!running && voice.speaking && (
              <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2.5 rounded-xl border border-[hsl(var(--accent-base)/0.35)] bg-[hsl(var(--bg-page))] px-3 py-2 text-xs shadow-lg" aria-live="polite">
                <Volume2 className="h-3.5 w-3.5 shrink-0 animate-pulse text-[hsl(var(--accent-base))]" />
                <span className="flex-1"><span className="font-medium text-[hsl(var(--fg-primary))]">{agent}</span><span className="text-[hsl(var(--fg-secondary))]"> is speaking…</span></span>
                <button type="button" onClick={voice.stop} className="dense shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                  Stop talking <kbd className="font-mono text-[10px]">Esc</kbd>
                </button>
              </div>
            )}
            {voice.error && voice.enabled && !voice.speaking && (
              <p className="mx-auto mb-2 max-w-3xl px-1 text-[11px] text-[hsl(var(--fg-dim))]">Couldn&apos;t speak that reply: {voice.error}</p>
            )}

            {slashItems.length > 0 && (
              <div role="listbox" aria-label="Skills and commands"
                className="dense absolute bottom-full left-4 right-4 z-20 mx-auto mb-1 max-w-3xl overflow-hidden rounded-xl border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] shadow-2xl">
                <p className="border-b border-[hsl(var(--border-default))] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-[hsl(var(--fg-dim))]">
                  Skills · ↑↓ to move · Enter to pick
                </p>
                {slashItems.map((it, i) => (
                  <button key={it.key} type="button" role="option" aria-selected={i === slashSel}
                    onMouseEnter={() => setSlashSel(i)} onClick={() => pickSlash(i)}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left ${i === slashSel ? "bg-[hsl(var(--accent-base)/0.12)]" : ""}`}>
                    {it.skill ? <Sparkles className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" /> : <Plus className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))]" />}
                    <span className="shrink-0 font-mono text-[12.5px] text-[hsl(var(--fg-primary))]">{it.label}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-[hsl(var(--fg-dim))]">{it.what}</span>
                  </button>
                ))}
                {slashQuery === "" && <p className="px-3 py-2 text-xs text-[hsl(var(--fg-dim))]">Type what you want done, like <span className="font-mono">/photo</span>, <span className="font-mono">/email</span> or <span className="font-mono">/invoice</span>.</p>}
              </div>
            )}
            {slashQuery !== undefined && slashQuery !== "" && slashItems.length === 0 && (
              <p className="absolute bottom-full left-4 right-4 mx-auto mb-1 max-w-3xl rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-3 py-2 text-xs text-[hsl(var(--fg-dim))] shadow-xl">
                No skill matches “{slashQuery}”. Press Enter to send it as a message.
              </p>
            )}

            <div className={`mx-auto max-w-3xl rounded-2xl border bg-[hsl(var(--bg-surface))] p-2 shadow-sm transition-colors ${listening ? "border-red-400/60" : "border-[hsl(var(--border-default))] focus-within:border-[hsl(var(--accent-base)/0.6)] focus-within:shadow-[0_0_0_3px_hsl(var(--accent-base)/0.12)]"}`}>
              {attachments.length > 0 && (
                <ul className="dense flex flex-wrap gap-2 px-1 pb-2">
                  {attachments.map((a) => (
                    <li key={a.key} className="group relative h-16 w-16 overflow-hidden rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))]" title={a.name}>
                      {a.kind === "image"
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={a.preview} alt={a.name} className="h-full w-full object-cover" />
                        : <span className="flex h-full w-full items-center justify-center"><Film className="h-5 w-5 text-[hsl(var(--fg-dim))]" /></span>}
                      {a.status === "uploading" && <span className="absolute inset-0 flex items-center justify-center bg-black/50"><Loader2 className="h-4 w-4 animate-spin text-white" /></span>}
                      {a.status === "error" && <span className="absolute inset-0 flex items-center justify-center bg-[hsl(var(--status-err)/0.6)] text-[10px] font-medium text-white">Failed</span>}
                      <button type="button" onClick={() => removeAttachment(a.key)} aria-label={`Remove ${a.name}`}
                        className="dense absolute right-0.5 top-0.5 rounded-full bg-black/70 p-0.5 text-white opacity-80 hover:opacity-100">
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex items-end gap-1.5">
              <button type="button" onClick={() => fileInput.current?.click()} title="Add a photo or video" aria-label="Add a photo or video"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                <ImagePlus className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => { setInput("/"); box.current?.focus(); }} title="Pick a skill (/)" aria-label="Pick a skill"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                <Sparkles className="h-4 w-4" />
              </button>
              <textarea
                onPaste={onPaste}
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
              <button type="button" onClick={() => void sendBackground(input)} disabled={!input.trim()}
                title={`Run in the background (Ctrl+Enter): ${agent} works on it in its own chat while you keep talking here`} aria-label="Run in the background"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] disabled:opacity-40">
                <Layers className="h-4 w-4" />
              </button>
              {running ? (
                <button type="button" onClick={stop} title="Stop (Esc)" aria-label="Stop"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--fg-secondary))] text-[hsl(var(--background))]">
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button type="submit" disabled={!input.trim() && !attachments.some((a) => a.status === "ready")} title="Send (Enter)" aria-label="Send"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--accent-base))] text-white transition-opacity hover:opacity-90 disabled:bg-[hsl(var(--border-default))] disabled:text-[hsl(var(--fg-dim))]">
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
              </div>
            </div>
            <p className="mx-auto mt-1.5 max-w-3xl px-1 text-[10px] text-[hsl(var(--fg-dim))]">
              Enter to send · Ctrl+Enter runs it in the background · <span className="font-mono">/</span> picks a skill · paste or drop a photo · Esc stops a turn
            </p>
          </form>
        </section>

        {/* Browser panel */}
        {browser.open && (
          <>
            <div role="separator" aria-orientation="vertical" aria-label="Resize browser panel" onPointerDown={startDrag}
              className="hidden w-1 shrink-0 cursor-col-resize bg-[hsl(var(--border-default))] hover:bg-[hsl(var(--accent-base)/0.5)] md:block" />
            <div className="fixed inset-0 z-40 md:static md:z-auto md:min-w-0" style={{ flexBasis: `${panelW}%` }}>
              <BrowserPanel b={browser} learn={learning.on ? {
                reader: learning.reader,
                setReader: learning.setReader,
                renderReader: (tab) => <ReaderView learning={learning} tab={tab} onLink={(u) => browser.navigate(tab.id, u)} onAsk={askAbout} />,
              } : undefined} agent={agent} onAgentOpen={(url) => {
                const ask = `Open ${url} in your browser and tell me in a sentence or two what's on it.`;
                browser.showScreen();
                // Busy here: run it alongside as a background task so the current turn keeps going.
                if (abort.current) void sendBackground(ask); else void sendRef.current(ask);
              }} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---- pieces ------------------------------------------------------------------

function Empty({ agent, onPick, onLearn }: { agent: string; onPick: (s: string) => void; onLearn: () => void }) {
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
      <button type="button" onClick={onLearn}
        className="group mx-auto mt-2 flex w-full max-w-xl items-center gap-3 rounded-xl border border-[hsl(var(--accent-base)/0.3)] bg-[hsl(var(--accent-base)/0.05)] p-3 text-left transition-colors hover:bg-[hsl(var(--accent-base)/0.10)]">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[hsl(var(--accent-base)/0.15)] text-[hsl(var(--accent-base))]"><GraduationCap className="h-4 w-4" /></span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-[hsl(var(--fg-primary))]">Learning Station</span>
          <span className="block text-xs text-[hsl(var(--fg-dim))]">Browse the web side by side with {agent}. Ask about any page, get quizzed, keep notes.</span>
        </span>
      </button>
    </div>
  );
}

/** The assistant's mark: the same orb as the sidebar brand. */
export function AgentMark({ size = "sm" }: { size?: "sm" | "lg" }) {
  const lg = size === "lg";
  return (
    <span aria-hidden className={`${lg ? "mx-auto h-12 w-12 rounded-2xl" : "h-6 w-6 rounded-lg"} grid shrink-0 place-items-center bg-gradient-to-br from-[hsl(var(--accent-base))] to-[hsl(var(--accent-glow))] shadow-[0_4px_14px_-4px_hsl(var(--accent-base)/0.6)]`}>
      <Orbit className={lg ? "h-6 w-6 text-white" : "h-3.5 w-3.5 text-white"} />
    </span>
  );
}

export function UserBubble({ text, token, onLink }: { text: string; token: string; onLink: (u: string) => void }) {
  // Attached files travel as "[Attached image #id: path]" lines; show them as thumbnails instead.
  const lines = text.split("\n");
  const files = lines.map((l) => ATTACH_RE.exec(l)).filter((m): m is RegExpExecArray => !!m);
  // Learning Station: "[Reading: url]" becomes a chip, and "> " lines are a highlighted passage.
  const reading = lines.map((l) => READING_RE.exec(l)?.[1]).find(Boolean);
  const rest = lines.filter((l) => !ATTACH_RE.test(l) && l !== ATTACH_NOTE && !READING_RE.test(l));
  const quote = rest.filter((l) => l.startsWith("> ") || l === ">").map((l) => l.slice(2)).join("\n").trim();
  const body = (quote ? rest.filter((l) => !(l.startsWith("> ") || l === ">")) : rest).join("\n").trim();
  return (
    <div className="flex flex-col items-end gap-1.5">
      {quote && (
        <blockquote className="max-w-[85%] whitespace-pre-wrap rounded-xl border-l-2 border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--bg-elevated))] px-3 py-1.5 text-xs italic text-[hsl(var(--fg-secondary))]">
          <span className="line-clamp-6">{quote}</span>
        </blockquote>
      )}
      {files.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {files.map(([, kind, id, path]) => (
            <a key={id} href={`/api/media?file=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`} target="_blank" rel="noreferrer" title={path}
              className="block h-28 w-28 overflow-hidden rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))]">
              {kind === "image"
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={`/api/media?file=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`} alt="Attached photo" className="h-full w-full object-cover" />
                : <span className="flex h-full w-full items-center justify-center"><Film className="h-6 w-6 text-[hsl(var(--fg-dim))]" /></span>}
            </a>
          ))}
        </div>
      )}
      {body && <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[hsl(var(--accent-base)/0.10)] px-3.5 py-2 text-sm text-[hsl(var(--fg-primary))]">{body}</div>}
      {reading && (
        <button type="button" onClick={() => onLink(reading)} title={`Reading ${reading}. Click to open it.`}
          className="dense flex max-w-[85%] items-center gap-1 rounded-full px-2 py-0.5 text-[10px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
          <BookOpen className="h-3 w-3 shrink-0" /><span className="truncate">while reading {hostOf(reading)}</span>
        </button>
      )}
    </div>
  );
}

export function AssistantBlock({ turn, live, agent, onLink, onSpeak, onSave }: {
  turn: AssistantTurn; live: boolean; agent: string; onLink: (u: string) => void; onSpeak?: (text: string) => void;
  /** Learning Station: keep this reply as a note in Memory. */
  onSave?: (text: string) => Promise<void>;
}) {
  // A saved turn still marked streaming that this page isn't reading was cut off (Console restart, closed tab).
  const streaming = turn.status === "streaming" && live;
  const cutOff = turn.status === "streaming" && !live;
  const empty = turn.parts.length === 0;
  const allSteps = turn.parts.flatMap((p) => (p.kind === "step" ? [p.step] : []));
  const plan = planFrom(allSteps);
  // The plan card stands in for todo_list calls, and Hermes loading its own tool list is noise.
  // Tool calls made for a plan item fold under that item in the plan card.
  const owner = plan ? stepsByPlanItem(allSteps) : new Map<ChatStep, string>();
  const work = new Map<string, ChatStep[]>();
  owner.forEach((id, s) => work.set(id, [...(work.get(id) ?? []), s]));
  const { projects } = useRefs();
  const groups = groupParts(turn.parts.filter((p) => p.kind !== "step" || !(isPlanStep(p.step) || isHousekeeping(p.step) || owner.has(p.step))));
  const runningStep = streaming ? [...allSteps].reverse().find((s) => s.status === "running") : undefined;
  const lastIsText = turn.parts[turn.parts.length - 1]?.kind === "text";
  return (
    <div className="flex flex-col gap-2">
      {turn.from && <FromLabel from={turn.from} />}
      <div className="flex items-center gap-2">
        <AgentMark />
        <span className="text-xs font-medium text-[hsl(var(--fg-secondary))]">{agent}</span>
      </div>
      {plan && <PlanCard plan={plan} live={streaming} work={work} onLink={onLink} />}
      {groups.map((g) =>
        g.kind === "text"
          ? <Markdown key={g.at} text={linkProjects(g.text, projects)} onLink={onLink} />
          : (
            // A run of back-to-back tool calls reads as one list instead of a stack of cards.
            <StepGroup key={g.at} steps={g.steps} live={live} streaming={streaming} onLink={onLink} />
          ),
      )}
      {streaming && !lastIsText && !runningStep && (
        <p className="flex items-center gap-2 text-xs text-[hsl(var(--fg-secondary))]" aria-live="polite">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[hsl(var(--accent-base))]" />
          {runningStep ? `${stepDoing(runningStep)}…` : empty ? `${agent} is thinking…` : "Deciding what to do next…"}
        </p>
      )}
      {streaming && lastIsText && <span aria-hidden className="h-3 w-1.5 animate-pulse bg-[hsl(var(--accent-base))]" />}
      {!streaming && lastIsText && (onSpeak || onSave) && (
        <div className="flex items-center gap-1">
          {onSpeak && (
            <button type="button" onClick={() => onSpeak(turn.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n"))}
              className="dense flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
              <Volume2 className="h-3 w-3" /> Read aloud
            </button>
          )}
          {onSave && (
            <SaveNoteButton text={turn.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n")} title="" onSave={(_, t) => onSave(t)} />
          )}
        </div>
      )}
      {cutOff && <p className="text-xs text-[hsl(var(--fg-dim))]">This turn was cut off before it finished.</p>}
      {turn.status === "stopped" && <p className="text-xs text-[hsl(var(--fg-dim))]">Stopped.</p>}
      {turn.status === "error" && <p className="rounded-md border border-[hsl(var(--status-err)/0.3)] bg-[hsl(var(--status-err-dim))] px-3 py-2 text-xs text-[hsl(var(--status-err))]">{turn.error ?? "Something went wrong."}</p>}
    </div>
  );
}

/**
 * Tool calls outside the plan. While the turn runs they show as they happen;
 * once it's done, a run of more than two folds into one line that opens on click.
 */
function StepGroup({ steps, live, streaming, onLink }: { steps: ChatStep[]; live: boolean; streaming: boolean; onLink: (u: string) => void }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? (streaming || steps.length <= 2);
  const failed = steps.filter((s) => stepFailed(s)).length;
  const fold = steps.length > 2;
  return (
    <div className="dense overflow-hidden rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))]">
      {fold && (
        <button type="button" onClick={() => setOpen(!shown)} aria-expanded={shown}
          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-[hsl(var(--border-default))]/25">
          <ChevronRight className={`h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))] transition-transform ${shown ? "rotate-90" : ""}`} />
          {streaming ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--accent-base))]" /> : <Wrench className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))]" />}
          <span className="font-medium">{streaming ? "Working" : "Worked through the steps"}</span>
          {failed > 0 && <span className="font-mono text-[10px] text-[hsl(var(--status-err))]">{failed} failed</span>}
          <span className="ml-auto font-mono text-[10px] text-[hsl(var(--fg-dim))]">{stepsSummary(steps)}</span>
        </button>
      )}
      {shown && (
        <div className={`divide-y divide-[hsl(var(--border-default))] ${fold ? "border-t border-[hsl(var(--border-default))]" : ""}`}>
          {steps.map((s, j) => <StepRow key={j} step={live ? s : { ...s, status: "done" }} onLink={onLink} />)}
        </div>
      )}
    </div>
  );
}

function StepRow({ step, onLink }: { step: ChatStep; onLink: (u: string) => void }) {
  const [open, setOpen] = useState(false);
  const running = step.status === "running";
  const url = URL_RE.exec(step.input ?? "")?.[0] ?? URL_RE.exec(step.output ?? "")?.[0];
  const secs = step.ended ? ((step.ended - step.started) / 1000).toFixed(1) : null;
  const summary = stepDetail(step);
  const failed = stepFailed(step);
  return (
    <div className="text-xs">
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <ChevronRight className={`h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))] transition-transform ${open ? "rotate-90" : ""}`} />
          {running ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--accent-base))]" />
            : failed ? <X className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--status-err))]" />
            : <Check className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--status-ok))]" />}
          <span className={`shrink-0 font-medium ${running ? "text-[hsl(var(--fg-primary))]" : ""}`}>{running ? `${stepDoing(step)}…` : stepLabel(step)}</span>
          {summary && <span className="min-w-0 truncate font-mono text-[11px] text-[hsl(var(--fg-dim))]">{summary}</span>}
        </button>
        {url && (
          <button type="button" onClick={() => onLink(url)} title={`Open ${url} in the browser panel`} aria-label="Open in browser panel"
            className="shrink-0 rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--accent-base))]"><Globe className="h-3.5 w-3.5" /></button>
        )}
        <span className={`shrink-0 font-mono text-[10px] ${failed ? "text-[hsl(var(--status-err))]" : "text-[hsl(var(--fg-dim))]"}`}>{running ? "running" : failed ? `failed${secs ? ` · ${secs}s` : ""}` : secs ? `${secs}s` : "done"}</span>
      </div>
      {open && (
        <div className="space-y-2 border-t border-[hsl(var(--border-default))] px-2.5 py-2">
          <p className="font-mono text-[10px] text-[hsl(var(--fg-dim))]"><Wrench className="mr-1 inline h-3 w-3" />{step.tool}</p>
          <Io label="Input" text={step.input} />
          <Io label="Result" text={running ? undefined : step.output} placeholder={running ? "Still running…" : "No result preview."} />
        </div>
      )}
    </div>
  );
}

const APPROVAL_LABEL: Record<string, string> = { once: "Allow once", session: "Allow for this chat", always: "Always allow", deny: "Deny" };

/** Get your attention when a command needs a yes: notification if the tab is hidden, plus a soft chime. */
function approvalAlert(a: Approval, agent: string) {
  try {
    if (document.hidden && "Notification" in window && Notification.permission === "granted") {
      new Notification(`${agent} needs your OK`, { body: a.description || a.command?.slice(0, 140) || "A command is waiting for approval.", tag: `approval-${a.request_id ?? ""}` });
    }
  } catch { /* not supported */ }
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880; g.gain.value = 0.05;
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.18);
    o.onended = () => void ctx.close();
  } catch { /* no audio */ }
}

/** A command waiting for your answer. Hermes refuses it on its own when the countdown runs out. */
function ApprovalCard({ approval, agent, onAnswer }: { approval: Approval; agent: string; onAnswer: (choice: string) => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, Math.round((approval.expires - now) / 1000));
  const choices = approval.choices.filter((c) => c in APPROVAL_LABEL && c !== "always");
  return (
    <div role="alertdialog" aria-label="Approval needed" className="mx-auto mb-2 max-w-3xl rounded-xl border border-amber-400/60 bg-[hsl(var(--bg-page))] px-3 py-2.5 text-xs shadow-lg">
      <div className="mb-1.5 flex items-center gap-2">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span className="font-medium text-[hsl(var(--fg-primary))]">{agent} wants to run a command that needs your OK</span>
        <span className="ml-auto font-mono text-[10px] text-[hsl(var(--fg-dim))]">{left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left` : "timing out"}</span>
      </div>
      {approval.description && <p className="mb-1.5 text-[hsl(var(--fg-secondary))]">{approval.description}</p>}
      {approval.command && (
        <pre className="mb-2 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[hsl(var(--bg-surface))] p-2 font-mono text-[11px] text-[hsl(var(--fg-primary))]">{approval.command}</pre>
      )}
      <div className="flex flex-wrap gap-1.5">
        {choices.map((c) => (
          <button key={c} type="button" onClick={() => onAnswer(c)}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${c === "deny"
              ? "border border-[hsl(var(--border-default))] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40"
              : "bg-amber-400/90 text-black hover:bg-amber-400"}`}>
            {APPROVAL_LABEL[c]}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Pinned above the text box while a turn runs: where the assistant is in its plan, and what it is doing right now. */
function NowBar({ turn, agent, onStop, onBackground }: { turn?: Turn; agent: string; onStop: () => void; onBackground: () => void }) {
  if (!turn || turn.role !== "assistant") return null;
  const steps = turn.parts.flatMap((p) => (p.kind === "step" ? [p.step] : []));
  const plan = planFrom(steps);
  const prog = plan ? planProgress(plan) : null;
  const runningStep = [...steps].reverse().find((s) => s.status === "running" && !isPlanStep(s));
  const writing = turn.parts[turn.parts.length - 1]?.kind === "text";
  const doing = runningStep ? stepDoing(runningStep) : writing ? "Writing the reply" : steps.length ? "Deciding what to do next" : "Thinking";
  return (
    <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2.5 rounded-xl border border-[hsl(var(--accent-base)/0.35)] bg-[hsl(var(--bg-page))] px-3 py-2 text-xs shadow-lg" aria-live="polite">
      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--accent-base))]" />
      <span className="min-w-0 flex-1 truncate">
        {prog?.current ? (
          <>
            <span className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">STEP {prog.index}/{prog.total}</span>{" "}
            <span className="font-medium text-[hsl(var(--fg-primary))]">{prog.current.content}</span>
            <span className="text-[hsl(var(--fg-dim))]"> · {doing}…</span>
          </>
        ) : (
          <><span className="font-medium text-[hsl(var(--fg-primary))]">{agent}</span><span className="text-[hsl(var(--fg-secondary))]"> · {doing}…</span></>
        )}
      </span>
      {prog && prog.total > 0 && (
        <span className="hidden h-1 w-16 shrink-0 overflow-hidden rounded-full bg-[hsl(var(--border-default))] sm:block">
          <span className="block h-full rounded-full bg-[hsl(var(--accent-base))] transition-all" style={{ width: `${(prog.done / prog.total) * 100}%` }} />
        </span>
      )}
      <button type="button" onClick={onBackground} title={`${agent} keeps going on this while you talk in a new chat. You'll hear when it's done.`}
        className="dense flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
        <Layers className="h-3 w-3" /> Background
      </button>
      <button type="button" onClick={onStop} className="dense shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
        Stop <kbd className="font-mono text-[10px]">Esc</kbd>
      </button>
    </div>
  );
}

/** The assistant's own task list, ticking off live (from its todo_list tool). */
function PlanCard({ plan, live, work, onLink }: { plan: PlanItem[]; live: boolean; work: Map<string, ChatStep[]>; onLink: (u: string) => void }) {
  const { done, total } = planProgress(plan);
  // Each item's tool calls stay folded; the item being worked on shows its calls while the turn runs.
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const withSteps = plan.filter((p) => (work.get(p.id) ?? []).length > 0);
  const isOpen = (p: PlanItem) => opened[p.id] ?? (live && p.status === "in_progress");
  const anyOpen = withSteps.some(isOpen);
  const finished = total > 0 && done === total;
  return (
    <div className="rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-3">
      <div className="dense mb-2 flex items-center gap-2 text-xs">
        <ListChecks className="h-3.5 w-3.5 text-[hsl(var(--accent-base))]" />
        <span className="font-medium">{finished ? "Plan done" : live ? "Working through the plan" : "Plan"}</span>
        {withSteps.length > 0 && (
          <button type="button" onClick={() => setOpened(Object.fromEntries(withSteps.map((p) => [p.id, !anyOpen])))}
            className="dense ml-auto rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
            {anyOpen ? "Hide steps" : "Show all steps"}
          </button>
        )}
        <span className={`${withSteps.length ? "" : "ml-auto "}font-mono text-[10px] text-[hsl(var(--fg-dim))]`}>{done} of {total} done</span>
      </div>
      <div className="mb-2.5 h-1 overflow-hidden rounded-full bg-[hsl(var(--border-default))]">
        <div className="h-full rounded-full bg-[hsl(var(--accent-base))] transition-all duration-500" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      <ol className="dense space-y-1.5">
        {plan.map((p) => {
          const doing = p.status === "in_progress";
          const steps = work.get(p.id) ?? [];
          const open = isOpen(p);
          const failed = steps.filter((s) => stepFailed(s)).length;
          const busy = live && steps.some((s) => s.status === "running");
          return (
            <li key={p.id}>
            <div onClick={steps.length ? () => setOpened((o) => ({ ...o, [p.id]: !open })) : undefined}
              className={`flex items-start gap-2.5 rounded-md px-1.5 py-1 text-[13px] leading-snug transition-colors ${doing && live ? "bg-[hsl(var(--accent-base)/0.10)]" : ""} ${steps.length ? "cursor-pointer hover:bg-[hsl(var(--border-default))]/25" : ""}`}>
              <span className="mt-0.5 shrink-0">
                {p.status === "completed" ? <CheckCircle2 className="h-4 w-4 text-[hsl(var(--fg-dim))]" />
                  : doing && live ? <Loader2 className="h-4 w-4 animate-spin text-[hsl(var(--accent-base))]" />
                  : p.status === "cancelled" ? <CircleSlash className="h-4 w-4 text-[hsl(var(--fg-dim))]" />
                  : <CircleDashed className="h-4 w-4 text-[hsl(var(--fg-dim))]" />}
              </span>
              <span className={
                p.status === "completed" || p.status === "cancelled" ? "text-[hsl(var(--fg-dim))] line-through decoration-[hsl(var(--fg-dim)/0.6)]"
                  : doing && live ? "font-medium text-[hsl(var(--fg-primary))]"
                  : "text-[hsl(var(--fg-secondary))]"
              }>
                {p.content}
              </span>
              {steps.length > 0 && (
                <button type="button" onClick={(e) => { e.stopPropagation(); setOpened((o) => ({ ...o, [p.id]: !open })); }} aria-expanded={open}
                  title={open ? "Hide the steps for this item" : "Show the steps for this item"}
                  className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                  {busy && <Loader2 className="h-3 w-3 animate-spin text-[hsl(var(--accent-base))]" />}
                  {failed > 0 && <span className="text-[hsl(var(--status-err))]">{failed} failed ·</span>}
                  {stepsSummary(steps)}
                  <ChevronRight className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`} />
                </button>
              )}
            </div>
            {open && steps.length > 0 && (
              <div className="dense ml-8 mt-1 mb-1.5 divide-y divide-[hsl(var(--border-default))] overflow-hidden rounded-lg border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))]">
                {steps.map((s, j) => <StepRow key={j} step={live ? s : { ...s, status: "done" }} onLink={onLink} />)}
              </div>
            )}
            </li>
          );
        })}
      </ol>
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

export function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

