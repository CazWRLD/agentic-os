"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive, ArchiveRestore, ArrowDown, ArrowUp, AudioLines, CalendarCheck, Camera, Check, CheckCircle2, ChevronLeft, ChevronRight, CircleDashed, CircleSlash, Clock3, Copy, Eye, Film, Forward, Globe, ImagePlus, Inbox, Loader2, Mic, Orbit, ListChecks, MessageSquarePlus, PanelLeftOpen, Pencil,
  PanelRightClose, PanelRightOpen, Plus, RotateCcw, Search, Sparkles, Square, Volume2, VolumeX, Wrench, X, GraduationCap, BookOpen, Layers, ShieldAlert,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import type { ModelRequest } from "@/components/learn3d/model-station";
import { MODEL_EVENT, lastModelBlock, type OpenModelDetail } from "@/lib/learn3d/chat-block";
import { useLearning, hostOf } from "./use-learning";
import { LearnBar, LearnEmpty, LiveThoughts, ReaderView, SaveNoteButton } from "./learn-station";
import { useWatch } from "./use-watch";
import { ThreadList, StateIcon, stateLabel, useProjectRows, useRows, projectDot, type Row } from "./thread-list";
import { ProjectSwitcher } from "./project-switcher";
import { ForwardDialog, type ForwardItem } from "./forward-dialog";
import { askNotify, lookedAt, markLooked, runWatch, useRuns } from "@/lib/run-watch";

// The Learning Station's 3D view: three.js and the viewer load only when a model is first opened.
const ModelStation = dynamic(() => import("@/components/learn3d/model-station"), {
  ssr: false,
  loading: () => <p className="m-auto flex h-full items-center justify-center gap-2 bg-[#060a08] font-mono text-xs text-[#4f9b72]"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading 3D…</p>,
});

/** A turn this page follows. `detached` means we stopped watching on purpose; the turn keeps going. */
type Ctl = AbortController & { detached?: boolean };
import { findSkills, type FindableSkill } from "@/lib/skill-finder";
import { isHousekeeping, isPlanStep, planFrom, planProgress, stepsByPlanItem, stepsSummary, stepFailed, stepDetail, stepDoing, stepLabel, type PlanItem } from "@/lib/chat-steps";
import { Markdown } from "./markdown";
import { DecideIn, DecisionAnswered, FromLabel, WorkingStrip, linkProjects, refreshRefs, setRefToken, useRefs } from "./ref-chip";
import { BrowserPanel, SCREEN, useBrowser } from "./browser-panel";
import { useReplyVoice } from "./use-reply-voice";
import { useTalkMode } from "./use-talk-mode";
import { makeRecognizer, type Rec } from "@/components/voice/voice-dock";
import { bargeIn, playChime, setHearing, speechBusy, stopAllSpeech, useSpeechBusy } from "@/components/voice/speech";
import type { ChatPart, ChatStep, ChatSummary, ChatThread, ChatTurn } from "@/lib/chats";
import { getCurrentChat, setCurrentChat } from "@/lib/current-chat";
import { setTurnMetaToken, TurnMetaLine } from "@/components/chat/turn-meta";
import { editMessage, showVersion, versionOf } from "@/lib/chat-versions";
import { WritingAssist, type WritingAssistHandle } from "@/components/autocorrect/writing-assist";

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
const SLASH_COMMANDS = [
  { cmd: "/thread", what: "Start a thread: type the task after it, it runs on its own and reports back" },
  { cmd: "/new", what: "Open a blank thread to work in yourself" },
  { cmd: "/main", what: "Back to Main" },
];
/** Learning Station messages note the page that was open: "[Reading: https://…]". */
const READING_RE = /^\[Reading: (https?:\/\/\S+)\]$/;
/** The message carried a screenshot of the browser panel (the picture itself isn't kept): "[Panel screenshot: https://…]". */
const SHOT_RE = /^\[Panel screenshot(?:: (https?:\/\/\S+))?\]$/;

export function ChatApp({ token, agent, skills = [] }: { token: string; agent: string; skills?: FindableSkill[] }) {
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  useEffect(() => { setRefToken(token); setTurnMetaToken(token); }, [token]);
  const browser = useBrowser(token);
  const activeUrl = browser.tabs.find((t) => t.id === browser.active)?.url ?? null;
  // Each message sent now carries a screenshot of the panel (the eye in the panel turns it off).
  const panelSeen = browser.share && browser.open && browser.active !== null && browser.active !== SCREEN && activeUrl !== null;
  const captureRef = useRef(browser.capture);
  captureRef.current = browser.capture;
  const capturing = useRef(false);
  // Learning Station: the assistant reads the page you have open, and notes go to Memory.
  const learning = useLearning(token, activeUrl);
  // Read inside stream handlers, which outlive a render.
  const learnOnRef = useRef(learning.on);
  learnOnRef.current = learning.on;
  // Learning Station 3D view: shown in the panel's place while a model is open.
  const [modelReq, setModelReq] = useState<ModelRequest | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const modelState = useRef<{ id: string; part: string | null; step: number | null } | null>(null);
  const modelOpenRef = useRef(false);
  modelOpenRef.current = modelOpen;
  const params = useSearchParams();
  // Replies are read aloud in the assistant's voice; speakAt marks the reply this page is reading.
  const voice = useReplyVoice(token);
  // Anything speaking in any window (another reply, a heads-up): talk mode and the watcher wait for it.
  const speechBusyNow = useSpeechBusy();
  const finishVoiceRef = useRef(voice.finish);
  finishVoiceRef.current = voice.finish;
  const beginVoice = voice.begin;
  const speakAt = useRef<number | null>(null);

  const [threads, setThreads] = useState<ChatSummary[]>([]);
  const [outboxCount, setOutboxCount] = useState(0);
  useEffect(() => { const on = (e: globalThis.Event) => setOutboxCount(Number((e as CustomEvent<number>).detail) || 0); window.addEventListener("aos:outbox", on); return () => window.removeEventListener("aos:outbox", on); }, []);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [activeBrain, setActiveBrain] = useState<{ id: string; label: string; provider: string; model: string; unavailable?: string; status?: string }[]>([]);
  const [globalBrain, setGlobalBrain] = useState("default");
  const [threadBrain, setThreadBrain] = useState("");
  const [brainBusy, setBrainBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const turnsRef = useRef<Turn[]>([]);
  turnsRef.current = turns;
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
  const [notice, setNotice] = useState<{ text: string; open?: string } | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const runs = useRuns(token);
  /** Main: the coordinator chat. */
  const [mainId, setMainId] = useState<string | null>(null);
  const mainRef = useRef<string | null>(null);
  mainRef.current = mainId;
  /** Messages sent to this chat while it works: they run, in order, as soon as the turn ends. */
  const [queued, setQueued] = useState<string[]>([]);
  const queuedRef = useRef<string[]>([]);
  queuedRef.current = queued;
  const [forwarding, setForwarding] = useState<ForwardItem | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const rows = useRows(threads, runs.runs, mainId);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  /** Project chats open right here too: the project of the chat on screen, and the project a new chat will start in. */
  const [threadProject, setThreadProject] = useState<string | null>(null);
  const [draftProject, setDraftProject] = useState<string | null>(null);
  const draftProjectRef = useRef<string | null>(null);
  draftProjectRef.current = draftProject;
  /** The saved title of the chat on screen (project chats aren't in the general list). */
  const [loadedTitle, setLoadedTitle] = useState<string | null>(null);
  const [projectChats, setProjectChats] = useState<Record<string, ChatSummary[]>>({});
  const projectRows = useProjectRows(projectChats, runs.runs);
  const refs = useRefs();
  const activeProject = threadId ? threadProject : draftProject;
  const activeProjectInfo = activeProject ? refs.projects.find((p) => p.id === activeProject) : undefined;
  const onMain = !!mainId && threadId === mainId;
  const selectedBrain = threadBrain || globalBrain;
  const here = threadId ? rows.find((r) => r.id === threadId) ?? (threadProject ? projectRows[threadProject]?.find((r) => r.id === threadId) : undefined) : undefined;
  // Reports that reached Main since you last looked at it.
  const [lookedTick, setLookedTick] = useState(0);
  useEffect(() => { const on = () => setLookedTick((n) => n + 1); window.addEventListener("aos:looked", on); return () => window.removeEventListener("aos:looked", on); }, []);
  const mainUnread = useMemo(() => {
    if (!mainId) return 0;
    const seen = lookedAt()[mainId] ?? 0;
    return runs.runs.filter((r) => r.report_to === mainId && r.status !== "running" && (r.ended ?? 0) > seen).length;
  }, [runs.runs, mainId, lookedTick]); // eslint-disable-line react-hooks/exhaustive-deps
  // A thread or project task finishing sends a report back (to Main, or the chat that started it): if that chat is on screen, show it.
  const projectDone = runs.runs.filter((r) => r.status !== "running").map((r) => r.thread_id + r.status + (r.ended ?? 0)).join();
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
    reloadProjectChats();
  }, [projectDone]); // eslint-disable-line react-hooks/exhaustive-deps
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const box = useRef<HTMLTextAreaElement | null>(null);
  /** The composer's writing check (underlines, dictation cleanup). */
  const assist = useRef<WritingAssistHandle | null>(null);
  const rec = useRef<Rec | null>(null);
  const split = useRef<HTMLDivElement | null>(null);

  // Learning Station: watch along (a video's transcript, or a screen you share) and share thoughts.
  const watch = useWatch(token, {
    videoUrl: () => (learning.page?.video ? learning.page.url : null),
    videoAt: () => learning.videoAt.current,
    title: () => learning.page?.data?.title ?? null,
    speak: (t) => { if (!abort.current && !speechBusy()) voice.readAloud(t); },
    busy: () => !!abort.current || speechBusy(),
  });
  const stopWatch = watch.stop;
  useEffect(() => { if (!learning.on) stopWatch(); }, [learning.on, stopWatch]);
  // One switch: the browser panel's "sees this" / Private. In the Learning Station, on means the
  // assistant watches along: a video with captions by its transcript, anything else by looking at
  // what the panel shows every so often. Private stops both.
  const canFollowVideo = !!learning.page?.video?.youtube && (learning.page.video.transcript?.length ?? 0) > 0;
  const watchWant = learning.on && browser.share ? (canFollowVideo ? "video" : "screen") : null;
  const { startVideo, startPanel } = watch;
  const capturePanel = browser.capture;
  useEffect(() => {
    if (watchWant === null) { stopWatch(); return; }
    if (watchWant === "video") startVideo();
    else startPanel(capturePanel);
  }, [watchWant, learning.page?.url, startVideo, startPanel, capturePanel, stopWatch]);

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
      if (!r.ok) return;
      const list = ((await r.json()) as { threads: ChatSummary[] }).threads;
      setThreads(list);
      const main = list.find((t) => t.main)?.id;
      if (main) setMainId(main);
    } catch { /* list stays as is */ }
  }, [auth]);

  /** One project's chats for the rail (loaded when its row unfolds, refreshed as runs end). */
  const loadProjectChats = useCallback(async (project: string) => {
    try {
      const r = await fetch(`/api/chat/threads?project=${encodeURIComponent(project)}`, { headers: auth });
      if (!r.ok) return;
      const list = ((await r.json()) as { threads: ChatSummary[] }).threads;
      setProjectChats((c) => ({ ...c, [project]: list }));
    } catch { /* list stays as is */ }
  }, [auth]);
  const projectChatsRef = useRef(projectChats);
  projectChatsRef.current = projectChats;
  const reloadProjectChats = useCallback(() => { for (const p of Object.keys(projectChatsRef.current)) void loadProjectChats(p); }, [loadProjectChats]);

  const openThread = useCallback(async (id: string | null, quiet = false, project?: string) => {
    // Switching chats while one is working: it keeps going on the server (it shows as Working in the thread list).
    if (abort.current) detachRef.current();
    setQueued([]);
    setRenaming(null);
    viewThread.current = id;
    runWatch.thread = id; // the chat on screen: no heads-up for a reply you're looking at
    setError(null);
    setThreadId(id);
    // Which project (if any) this chat is in: known from the list right away, confirmed by the saved chat below.
    setThreadProject(id ? project ?? null : null);
    setDraftProject(null);
    setLoadedTitle(null);
    setCurrentChat(id); // the Brain view text box continues this conversation
    const u = new URL(window.location.href);
    if (id) u.searchParams.set("thread", id); else u.searchParams.delete("thread");
    window.history.replaceState(null, "", u);
    if (!id) { setTurns([]); box.current?.focus(); return; }
    try {
      const r = await fetch(`/api/chat/threads/${id}`, { headers: auth });
      // The remembered chat was deleted: go to Main (or a blank thread until Main is known; its lookup opens it then).
      if (r.status === 404 && quiet) { void openThreadRef.current(mainRef.current); return; }
      if (!r.ok) throw new Error(r.status === 404 ? "That chat no longer exists." : `load ${r.status}`);
      const t = (await r.json()) as ChatThread;
      if (viewThread.current !== id) return; // you clicked another chat meanwhile
      stick.current = true;
      setThreadProject(t.project ?? null);
      setLoadedTitle(t.title);
      setTurns(t.turns);
      setQueued((t as ChatThread & { queued?: string[] }).queued ?? []);
      markLooked(id, Math.max(Date.now(), t.updated));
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
    const t = threads.find((x) => x.id === id);
    if (!window.confirm(`Delete “${t?.title ?? "this thread"}” for good? Put it away instead if you might want it later.`)) return;
    await fetch(`/api/chat/threads/${id}`, { method: "DELETE", headers: auth }).catch(() => {});
    if (id === threadId) void openThread(mainRef.current);
    void loadThreads();
  }, [auth, threadId, threads, openThread, loadThreads]);

  /** Put a thread away (or bring it back): it leaves the list but keeps everything. */
  const resolveThread = useCallback(async (id: string, resolved: boolean) => {
    await fetch(`/api/chat/threads/${id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ resolved }) }).catch(() => {});
    if (resolved && id === threadId) { setNotice({ text: "Resolved. Find it under Resolved in the thread list." }); void openThread(mainRef.current); }
    void loadThreads();
  }, [auth, threadId, openThread, loadThreads]);

  const renameThread = useCallback(async (id: string, title: string) => {
    setRenaming(null);
    if (!title.trim()) return;
    await fetch(`/api/chat/threads/${id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ title }) }).catch(() => {});
    void loadThreads();
    void runs.refresh();
  }, [auth, loadThreads]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * A thread from the list or a card opens right here, project chats too: a
   * project's chat keeps its project's brief, folder and memory on the server,
   * so it carries on exactly as it would on the Projects page.
   */
  const openRow = useCallback((r: { id: string; project?: string }) => {
    const p = r.project ?? runs.runs.find((x) => x.thread_id === r.id)?.project;
    void openThread(r.id, false, p);
  }, [runs.runs, openThread]);

  /** Start a new chat inside a project, from Chat: the first message creates it there. */
  const newInProject = useCallback((project: string) => {
    void openThread(null);
    setDraftProject(project);
    setTimeout(() => box.current?.focus(), 0);
  }, [openThread]);

  /** A project's latest chat (or a new one in it when it has none). */
  const continueProject = useCallback(async (project: string) => {
    try {
      const r = await fetch(`/api/chat/threads?project=${encodeURIComponent(project)}`, { headers: auth });
      const list = r.ok ? ((await r.json()) as { threads: ChatSummary[] }).threads : [];
      setProjectChats((c) => ({ ...c, [project]: list }));
      const latest = list.find((t) => !t.resolved) ?? list[0];
      if (latest) void openThread(latest.id, false, project); else newInProject(project);
    } catch { newInProject(project); }
  }, [auth, openThread, newInProject]);

  // Thread cards and live chips link to /chat?thread=…: open those in place instead of reloading the page.
  useEffect(() => {
    const on = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      // A project chat's link (/projects?project=…&thread=…) opens here as well; a link to the project alone still goes to Projects.
      const a = (e.target as HTMLElement).closest?.("a[href^='/chat?thread='], a[href^='/projects?project=']") as HTMLAnchorElement | null;
      if (!a || a.hasAttribute("data-projects-page")) return;
      const u = new URL(a.href);
      const id = u.searchParams.get("thread");
      if (!id) return;
      e.preventDefault();
      void openThreadRef.current(id, false, u.searchParams.get("project") ?? undefined);
    };
    document.addEventListener("click", on);
    return () => document.removeEventListener("click", on);
  }, []);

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
    } else if (id) void openThread(id);
    else {
      // No thread in the URL: the conversation the Brain view text box was in, else Main.
      const last = getCurrentChat();
      if (last) void openThread(last, true);
    }
    void fetch("/api/chat/main", { headers: auth }).then(async (r) => {
      if (!r.ok) return;
      const { id: main } = (await r.json()) as { id: string };
      setMainId(main);
      if (!viewThread.current && !q && !new URL(window.location.href).searchParams.get("thread")) void openThreadRef.current(main);
    }).catch(() => {});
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

  useEffect(() => {
    let live = true;
    const load = () => void fetch(`/api/brains${threadId ? `?thread=${threadId}` : ""}`, { headers: auth }).then((r) => r.ok ? r.json() : Promise.reject()).then((d: { brains: typeof activeBrain; active: string; thread: string }) => {
      if (live) { setActiveBrain(d.brains); setGlobalBrain(d.active); setThreadBrain(d.thread ?? ""); }
    }).catch(() => { if (live) setActiveBrain([]); });
    load();
    window.addEventListener("aos:brain", load); // switched from the ring's model pill
    return () => { live = false; window.removeEventListener("aos:brain", load); };
  }, [auth, threadId]);
  const chooseBrain = useCallback(async (id: string) => {
    if (brainBusy) return;
    setBrainBusy(true);
    try {
      const isGlobal = !threadId || onMain;
      const res = await fetch("/api/brains", {
        method: "PATCH", headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify(isGlobal ? { brain: id } : { brain: id === globalBrain ? "" : id, thread: threadId }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string; active?: string };
      if (!res.ok) throw new Error(data.error ?? `Could not switch brain (${res.status})`);
      if (isGlobal) { setGlobalBrain(data.active ?? id); setThreadBrain(""); }
      else setThreadBrain(id === globalBrain ? "" : id);
      setError(null);
    } catch (e) { setError((e as Error).message); }
    finally { setBrainBusy(false); }
  }, [auth, threadId, onMain, brainBusy, globalBrain]);

  /** The last few lines of the chat, so the dictation cleanup knows the names and words in play. */
  const assistContext = useCallback(() => turnsRef.current.slice(-6).flatMap((t) => {
    const text = t.role === "user" ? splitSent(t.content).typed : replyOf(t);
    return text.trim() ? [`${t.role === "user" ? "User" : agent}: ${text.replace(/\s+/g, " ").slice(0, 600)}`] : [];
  }), [agent]);

  const send = useCallback(async (raw: string) => {
    const typed = raw.trim();
    const files = attRef.current;
    if (typed === "/new" || typed === "/clear") { setInput(""); void openThread(null); return; }
    if (typed === "/main") { setInput(""); void openThread(mainRef.current); return; }
    const spin = /^\/thread(?:\s+|$)([\s\S]*)$/.exec(typed);
    if (spin) {
      if (!spin[1].trim()) { setInput("/thread "); return; }
      setInput("");
      void startThread(spin[1].trim());
      return;
    }
    // Busy here: it waits its turn and runs as soon as this one ends.
    if (running) {
      const id = viewThread.current;
      if (!id || files.length) { setNotice({ text: `${agent} is mid-reply here. Send photos once it's done, or say /thread and the task to start it on its own.` }); return; }
      setInput("");
      try {
        const r = await fetch("/api/chat", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ text: typed, thread_id: id, queue: true }) });
        const d = (await r.json().catch(() => ({}))) as { queued?: boolean; error?: string };
        if (!r.ok || !d.queued) throw new Error(d.error ?? `chat ${r.status}`);
        setQueued((q) => [...q, typed]);
        void runs.refresh();
      } catch (e) { setInput(typed); setError((e as Error).message); }
      return;
    }
    if (files.some((a) => a.status === "uploading")) { setError("One moment: a file is still uploading."); return; }
    const ready = files.filter((a) => a.status === "ready");
    if (!typed && !ready.length) return;
    if (capturing.current) return;
    // What the panel shows right now goes along as one screenshot (only while it's open, on screen and shared).
    capturing.current = true;
    let shot: string | null = null;
    // The 3D view stands in for the panel: no page screenshot then (the model's state goes along as text).
    try { shot = modelOpenRef.current ? null : await captureRef.current(); } finally { capturing.current = false; }
    // Files go along as their path on this machine, so Hermes can open them with its own tools.
    const base = ready.length
      ? [typed || (ready.length > 1 ? "What's in these?" : "What's in this?"), ...ready.map((a) => `[Attached ${a.kind} #${a.id}: ${a.path}]`), ATTACH_NOTE].join("\n")
      : typed;
    // In the Learning Station the page you have open goes along, so the assistant reads what you read.
    const learn = learning.on ? {
      url: modelOpenRef.current ? undefined : activeUrl ?? undefined, at: modelOpenRef.current ? undefined : learning.videoAt.current ?? undefined,
      model: modelOpenRef.current && modelState.current ? modelState.current : undefined,
    } : undefined;
    const read = learn?.url ? `${base}\n[Reading: ${learn.url}]` : base;
    const text = shot ? `${read}\n[Panel screenshot${activeUrl ? `: ${activeUrl}` : ""}]` : read;
    setAttachments([]);
    setDropHint(false);

    setInput("");
    setError(null);
    stick.current = true;
    const now = Date.now();
    setTurns((ts) => [...ts, { role: "user", content: text, at: now }, { role: "assistant", parts: [], at: now, status: "streaming" }]);
    speakAt.current = now;
    beginVoice({ key: `reply:${threadId ?? "new"}:${now}` });
    const ctl: Ctl = new AbortController();
    lastAsk.current = typed;
    await watchRun(ctl, () => fetch("/api/chat", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      // queue: if a turn started here meanwhile (a queued message, a decision), this waits its turn instead of bouncing.
      body: JSON.stringify({ text, thread_id: threadId ?? undefined, project: !threadId ? draftProject ?? undefined : undefined, learn, queue: !!threadId, image: shot ?? undefined, brain: selectedBrain, queue_offline: !(threadId ? threadProject : draftProject) }),
      signal: ctl.signal,
    }));
  }, [auth, running, threadId, openThread, beginVoice, learning, activeUrl, agent, selectedBrain, draftProject, threadProject]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Load the saved copy of the chat on screen (after an edit or a version switch, the server's copy is the real one). */
  const reloadTurns = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/chat/threads/${id}`, { headers: auth });
      if (!r.ok || viewThread.current !== id || abort.current) return;
      setTurns(((await r.json()) as ChatThread).turns);
    } catch { /* the page keeps what it shows */ }
  }, [auth]);

  /**
   * Edit a message you sent, the way Claude.ai does: the chat is cut back to
   * that message, the edited text goes to Hermes with the history before it,
   * and the reply starts fresh. What was there before stays as an earlier
   * version of the message (the < 1/2 > arrows on it).
   */
  const editSent = useCallback(async (index: number, typed: string, regenerate = false) => {
    const id = viewThread.current;
    const old = turnsRef.current[index];
    if (running || abort.current || !id || !old || old.role !== "user") return;
    // Regenerate: the same message again, so the reply starts fresh and the old one stays as version 1.
    const text = regenerate ? old.content : rejoinSent(typed, old.content);
    if (!regenerate && (!typed.trim() || text === old.content)) return;
    const edited = editMessage(turnsRef.current, index, text);
    if (!edited) return;
    setError(null);
    stick.current = true;
    const now = Date.now();
    setTurns([...edited, { role: "assistant", parts: [], at: now, status: "streaming" }]);
    speakAt.current = now;
    beginVoice({ key: `reply:${id}:${now}` });
    lastAsk.current = typed;
    const ctl: Ctl = new AbortController();
    let failed: string | null = null;
    await watchRun(ctl, async () => {
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ text, thread_id: id, edit: { index, was: old.content }, brain: selectedBrain }),
        signal: ctl.signal,
      });
      if (!r.ok) failed = ((await r.clone().json().catch(() => ({}))) as { error?: string }).error ?? `edit ${r.status}`;
      return r;
    });
    // The saved chat is the real one: its versions carry the server's timestamps (and if the edit was refused, nothing changed).
    if (viewThread.current === id && !abort.current) await reloadTurns(id);
    if (failed) setError(failed);
  }, [auth, running, beginVoice, reloadTurns]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Ask again: the reply at `at` is answered fresh from the message before it (Claude's Retry). */
  const regenerate = useCallback((at: number) => {
    const ts = turnsRef.current;
    let u = at - 1;
    while (u >= 0 && ts[u].role !== "user") u--;
    const m = ts[u];
    if (u < 0 || !m || m.role !== "user") return;
    void editSent(u, splitSent(m.content).typed, true);
  }, [editSent]);

  /** Show another version of an edited message, with the replies that version had. */
  const switching = useRef(false);
  const pickVersion = useCallback(async (index: number, to: number) => {
    const id = viewThread.current;
    const old = turnsRef.current[index];
    if (running || abort.current || switching.current || !id || !old || old.role !== "user") return;
    const next = showVersion(turnsRef.current, index, to);
    if (!next || next === turnsRef.current) return;
    switching.current = true;
    setTurns(next);
    try {
      const r = await fetch(`/api/chat/threads/${id}`, {
        method: "PATCH", headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ version: { index, was: old.content, to } }),
      });
      const d = (await r.json().catch(() => ({}))) as { turns?: Turn[]; error?: string };
      if (!r.ok || !d.turns) throw new Error(d.error ?? `version ${r.status}`);
      if (viewThread.current === id) setTurns(d.turns);
    } catch (e) {
      setError((e as Error).message);
      await reloadTurns(id);
    } finally { switching.current = false; }
  }, [auth, running, reloadTurns]);

  /**
   * Start a thread: a chat of its own where the work runs while you keep
   * talking here. It reports back to Main (or to the thread you're in).
   */
  const startThread = useCallback(async (task: string, title?: string) => {
    askNotify();
    setError(null);
    try {
      const r = await fetch("/api/chat/forward", {
        method: "POST", headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ text: "", note: task, title, from: viewThread.current ?? mainRef.current ?? undefined, target: { kind: "thread" } }),
      });
      const d = (await r.json().catch(() => ({}))) as { thread_id?: string; error?: string };
      if (!r.ok || !d.thread_id) throw new Error(d.error ?? `thread ${r.status}`);
      setNotice({ text: `Started a thread: “${title ?? (task.length > 60 ? `${task.slice(0, 57)}…` : task)}”. It reports back to Main when it's done or needs you.`, open: d.thread_id });
      void loadThreads();
      void runs.refresh();
    } catch (e) { setError((e as Error).message); }
  }, [auth, loadThreads]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Follow a turn that runs on the server: read its events into the open chat.
   * The turn doesn't depend on this page. Leaving the chat only detaches.
   * `joined`: you opened a chat that was already working. Its events replay from the start, so
   * the pages in it wait as tabs: clicking a chat never opens the browser panel.
   */
  const watchRun = async (ctl: Ctl, open: () => Promise<Response>, joined = false) => {
    setRunning(true);
    abort.current = ctl;
    try {
      const r = await open();
      // It went in the queue: the chat was already busy. Show it waiting, and follow the turn that's running.
      if (r.ok && (r.headers.get("content-type") ?? "").includes("application/json")) {
        const d = (await r.json().catch(() => ({}))) as { queued?: boolean; thread_id?: string; offline?: boolean };
        // Hermes is offline: the message waits on disk (lib/chat-runs.ts outbox) and the chat shows it waiting.
        if (d.queued && d.offline) {
          const note: AssistantTurn = { role: "assistant", parts: [{ kind: "text", text: "Queued — will send when Hermes reconnects." }], at: Date.now(), status: "done" };
          setTurns((ts) => (ts[ts.length - 1]?.role === "assistant" ? [...ts.slice(0, -1), note] : [...ts, note]));
          const id = d.thread_id;
          if (id && id !== threadIdRef.current) {
            viewThread.current = id;
            runWatch.thread = id;
            setThreadId(id);
            setCurrentChat(id);
            const u = new URL(window.location.href);
            u.searchParams.set("thread", id);
            window.history.replaceState(null, "", u);
            void loadThreads();
          }
          setError("Hermes offline — message saved to disk and will send when it reconnects.");
          setOutboxCount((n) => n + 1);
          window.dispatchEvent(new Event("aos:health"));
          return;
        }
        if (d.queued) {
          setTurns((ts) => {
            const user = ts[ts.length - 2];
            if (user?.role === "user") setQueued((q) => [...q, user.content]);
            return ts.slice(0, -2);
          });
          const id = d.thread_id ?? viewThread.current;
          if (id) setTimeout(() => { if (viewThread.current === id && !abort.current) void attachRef.current(id); }, 50);
          return;
        }
      }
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
              const p = draftProjectRef.current;
              if (!threadIdRef.current) { setThreadProject(p); setDraftProject(null); if (p) { void loadProjectChats(p); void refreshRefs(true); } }
              setThreadId(ev.id);
              setCurrentChat(ev.id);
              const u = new URL(window.location.href);
              u.searchParams.set("thread", ev.id);
              window.history.replaceState(null, "", u);
              void loadThreads();
            }
          } else if (ev.type === "step") {
            apply(ev);
            // In the Learning Station, or in a chat that was already working, these wait in the panel as tabs instead of opening it.
            const quiet = joined || learnOnRef.current;
            // Its own browser: watch it live. Page readers (web_extract and the like): open the page as a tab.
            // Working the TradingView chart (scripts/tradingview.mjs): its window shows over the panel.
            if (/tradingview\.(mjs|cmd|bat)\b/i.test(ev.input ?? "")) { if (!joined) browser.openTradingView(); }
            else if (/^browser_/.test(ev.tool) && !/^browser_vault/.test(ev.tool)) browser.showScreen(!quiet);
            else {
              const url = BROWSING_TOOL.test(ev.tool) ? URL_RE.exec(ev.input ?? "")?.[0] : undefined;
              if (url) browser.openUrl(url, "agent", !quiet);
            }
          } else if (ev.type === "approval") {
            setApproval(ev);
            approvalAlert(ev, agent);
          } else if (ev.type === "approval_done") {
            setApproval((a) => (!a || !ev.request_id || a.request_id === ev.request_id ? null : a));
          } else if (ev.type !== "start") {
            apply(ev);
            if (ev.type === "text") said += ev.text;
            // Threads (and project handoffs) it started: the saved reply now links each card to its live thread.
            // A 3D model in the reply (```model3d): open it in the Learning Station.
            if (ev.type === "done" && said.includes("```model3d")) {
              const m = lastModelBlock(said);
              if (m) window.dispatchEvent(new CustomEvent<OpenModelDetail>(MODEL_EVENT, { detail: m }));
            }
            if (ev.type === "done" && /```(thread|handoff)/.test(said)) {
              const id = viewThread.current;
              if (id) void fetch(`/api/chat/threads/${id}`, { headers: auth }).then(async (r) => {
                if (!r.ok || viewThread.current !== id) return;
                const t = (await r.json()) as ChatThread;
                setTurns(t.turns);
                void loadThreads();
                void runs.refresh();
                void refreshRefs(true);
              }).catch(() => {});
            }
            // "Play / put on / watch …": the video goes in the player beside the chat, where you can hear it.
            if (ev.type === "done" && !joined && /\b(play|put on|watch|show me)\b/i.test(lastAsk.current)) {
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
      // What you sent while it worked starts now on the server: follow it here.
      const id = viewThread.current;
      if (!ctl.detached && id && queuedRef.current.length && !ctl.signal.aborted) {
        setTimeout(() => { if (viewThread.current === id && !abort.current) void openThreadRef.current(id); }, 900);
      }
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
    finishVoiceRef.current(); // nothing more will be fed: say what's queued, then free the player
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
    await watchRun(ctl, async () => r, true);
  }, [auth]); // eslint-disable-line react-hooks/exhaustive-deps
  const attachRef = useRef(attach);
  attachRef.current = attach;

  // A choice on a decision card answers in the chat it's in (queued if the chat is mid-turn).
  useEffect(() => {
    const on = (e: globalThis.Event) => {
      const d = (e as CustomEvent<{ text: string; thread: string | null }>).detail;
      if (!d?.text) return;
      if (!d.thread || d.thread === viewThread.current) { void sendRef.current(d.text); return; }
      // A choice on a report in Main goes to the thread that asked; you stay where you are.
      void fetch("/api/chat", {
        method: "POST", headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ text: d.text, thread_id: d.thread, queue: true, background: true }),
      }).then(async (r) => {
        if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `chat ${r.status}`);
        void r.body?.cancel().catch(() => {});
        setNotice({ text: `Sent your answer to “${rowsRef.current.find((x) => x.id === d.thread)?.title ?? "the thread"}”. It carries on from there.`, open: d.thread! });
        void runs.refresh();
      }).catch((err: Error) => setError(err.message));
    };
    window.addEventListener("aos:decide", on);
    return () => window.removeEventListener("aos:decide", on);
  }, [auth]); // eslint-disable-line react-hooks/exhaustive-deps

  // Looking at a chat marks what's in it as seen (Ready threads turn Done, Main's new-report count clears).
  useEffect(() => { if (threadId && turns.length) markLooked(threadId); }, [threadId, turns.length]);

  // Talk mode: hands-free conversation. Speak, pause, and it sends; the reply is read aloud, then it listens again.
  const talk = useTalkMode({
    busy: running || speechBusyNow || listening,
    typing: !!input.trim(),
    send: (t) => void sendRef.current(t),
    onError: setError,
  });
  const talkToggle = talk.toggle;

  // ---- Learning Station ------------------------------------------------------

  const setLearnOn = learning.setOn;
  const setBrowserOpen = browser.setOpen;
  const openTab = browser.openUrl;
  // The station doesn't open the browser panel by itself: it opens when you open a page, a video or a model.
  const enterLearn = useCallback((url?: string | null) => {
    setLearnOn(true);
    if (!url) return;
    setPanelW((w) => Math.max(w, 55));
    openTab(url, "you");
  }, [setLearnOn, openTab]);

  // 3D models share the panel's space. If a model opened the panel, closing the model closes it again.
  const browserOpenRef = useRef(false);
  browserOpenRef.current = browser.open;
  const modelOpenedPanel = useRef(false);
  const openModel = useCallback(() => {
    if (!browserOpenRef.current) modelOpenedPanel.current = true;
    setBrowserOpen(true);
    setPanelW((w) => Math.max(w, 55));
    setModelOpen(true);
  }, [setBrowserOpen]);
  const closeModel = useCallback(() => {
    setModelOpen(false);
    if (modelOpenedPanel.current) setBrowserOpen(false);
    modelOpenedPanel.current = false;
  }, [setBrowserOpen]);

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

  // A model from the chat (a reply's model3d card, or an automatic open when the reply ends).
  useEffect(() => {
    // (Event is the stream's event type in this file; this one is the DOM's.)
    const on = (e: globalThis.Event) => {
      const d = (e as CustomEvent<OpenModelDetail>).detail;
      if (!d || (!d.id && !d.scene)) return;
      enterLearn();
      setModelReq({ ...d, nonce: Date.now() });
      openModel();
    };
    window.addEventListener(MODEL_EVENT, on);
    return () => window.removeEventListener(MODEL_EVENT, on);
  }, [enterLearn, openModel]);
  useEffect(() => { if (!learning.on) closeModel(); }, [learning.on, closeModel]);
  // Hiding the panel by hand settles it: the next model decides afresh.
  useEffect(() => { if (!browser.open) modelOpenedPanel.current = false; }, [browser.open]);
  const onModelState = useCallback((st: { id: string; part: string | null; step: number | null } | null) => { modelState.current = st; }, []);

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

  // The jump-to-latest button shows once you're more than about a screen above the newest message.
  const [farUp, setFarUp] = useState(false);
  const measure = () => {
    const el = scroller.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = gap < 80;
    setFarUp(gap > Math.max(400, el.clientHeight * 0.75));
  };

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
    measure();
  }, [turns]);

  const onScroll = measure;
  const toLatest = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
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
      else if (e.key === "Escape" && abort.current) { e.preventDefault(); stop(); voice.stop(); stopAllSpeech(); }
      else if (e.key === "Escape" && (voice.speaking || speechBusy())) { e.preventDefault(); voice.stop(); stopAllSpeech(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stop, voice, talkToggle]);

  // ---- voice: read the reply aloud as it streams ---------------------------

  const { feed: feedVoice, stop: stopVoice, finish: finishVoice } = voice;
  useEffect(() => {
    const last = turns[turns.length - 1];
    if (!last || last.role !== "assistant" || last.at !== speakAt.current) return;
    if (last.status === "stopped" || last.status === "error") { speakAt.current = null; if (last.status === "stopped") stopVoice(); else finishVoice(); return; }
    const text = last.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n");
    const final = last.status !== "streaming";
    feedVoice(text, final);
    if (final) speakAt.current = null;
  }, [turns, feedVoice, stopVoice, finishVoice]);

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
    if (it.label === "/thread") { setInput("/thread "); box.current?.focus(); return; }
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
    let heardAny = false;
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript; else interim += res[0].transcript;
      }
      heardAny = true;
      setInput(base + (finalText + interim).trim());
    };
    r.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") setError(`mic: ${e.error}`); };
    r.onend = () => {
      rec.current = null; setListening(false); setHearing(false); box.current?.focus();
      // Speech recognition mishears ("word on" for "work on"): a cleanup pass, shown as a diff to keep or revert.
      if (heardAny) setTimeout(() => assist.current?.reviewDictation(base), 80);
    };
    // The user is about to talk: Celeste stops speaking now, in every window (barge-in).
    bargeIn();
    setHearing(true);
    setListening(true);
    try { r.start(); } catch (e) { setListening(false); setHearing(false); setError((e as Error).message); }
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
        <aside aria-label="Threads" onClick={(e) => { if ((e.target as HTMLElement).closest("nav button, aside > div > button")) setMobileList(false); }}
          className={`${mobileList ? "fixed inset-0 z-40 flex bg-[hsl(var(--background))]" : "hidden"} w-full shrink-0 flex-col border-r border-[hsl(var(--border-default))] md:static md:z-auto md:w-64 md:bg-[hsl(var(--bg-surface))] ${showThreads ? "md:flex" : "md:hidden"}`}>
          <ThreadList rows={rows} current={threadId} mainId={mainId} mainUnread={mainUnread} agent={agent} mobile={mobileList}
            projects={refs.projects} projectRows={projectRows} currentProject={activeProject}
            onLoadProject={(id) => void loadProjectChats(id)} onNewInProject={newInProject}
            onOpen={openRow} onNew={() => void openThread(null)} onHide={() => { setShowThreads(false); setMobileList(false); }}
            onResolve={(id, r) => void resolveThread(id, r)} onDelete={(id) => void removeThread(id)}
            onStop={(id) => void fetch("/api/chat/stop", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ thread_id: id }) }).then(() => runs.refresh())} />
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
          <header data-panel={browser.open ? "open" : undefined} className="chat-header flex h-10 shrink-0 items-center gap-2 whitespace-nowrap border-b border-[hsl(var(--border-default))] px-3 text-xs">
            <button type="button" onClick={() => { setShowThreads(true); setMobileList(true); }} title="Show chats" aria-label="Show chats"
              className={`rounded-md p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 ${showThreads ? "md:hidden" : ""}`}><PanelLeftOpen className="h-4 w-4" /></button>
            {onMain ? (
              <span className="flex min-w-[2.5rem] flex-1 items-center gap-2 overflow-hidden">
                <span className="shrink-0 font-semibold">Main</span>
                <span className="hidden truncate text-[11px] text-[hsl(var(--fg-dim))] sm:inline">{agent} answers quick asks here and starts threads for real work</span>
              </span>
            ) : threadId && renaming !== null ? (
              <form className="flex min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); void renameThread(threadId, renaming); }}>
                <input autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} onBlur={() => void renameThread(threadId, renaming)}
                  onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setRenaming(null); } }} aria-label="Thread name" maxLength={70}
                  className="min-w-0 flex-1 rounded-md border border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--bg-page))] px-2 py-0.5 font-medium outline-none" />
              </form>
            ) : (
              <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                {mainId && (
                  <button type="button" onClick={() => void openThread(mainId)} title="Back to Main"
                    className="hidden shrink-0 items-center gap-1 rounded-md px-1 py-0.5 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] sm:flex">
                    Main <ChevronRight className="h-3 w-3" />
                  </button>
                )}
                {activeProject && (
                  <a href={`/projects?project=${encodeURIComponent(activeProject)}`} data-projects-page
                    title={`This chat is in the project “${activeProjectInfo?.name ?? "a project"}”: it uses that project's brief, folder and memory. Click to see it on the Projects page.`}
                    className="hidden min-w-0 max-w-[45%] items-center gap-1 rounded-md px-1 py-0.5 lg:flex text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                    <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: activeProjectInfo ? projectDot(activeProjectInfo.hue) : "hsl(var(--fg-dim))" }} />
                    <span className="truncate">{activeProjectInfo?.name ?? "Project"}</span>
                    <ChevronRight className="h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))]" />
                  </a>
                )}
                {threadId ? (
                  <button type="button" onClick={() => setRenaming(here?.title ?? threads.find((t) => t.id === threadId)?.title ?? loadedTitle ?? "")} title="Rename this thread"
                    className="min-w-0 truncate rounded px-0.5 text-left font-medium hover:bg-[hsl(var(--border-default))]/40">
                    {here?.title ?? threads.find((t) => t.id === threadId)?.title ?? loadedTitle ?? "Thread"}
                  </button>
                ) : <span className="truncate font-medium">{activeProject ? "New chat" : "New thread"}</span>}
                {here && (
                  <span className={`flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    here.state === "needs_you" ? "bg-amber-400/15 text-amber-400" : here.state === "working" ? "bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--accent-base))]"
                      : here.state === "failed" ? "bg-[hsl(var(--status-err-dim))] text-[hsl(var(--status-err))]" : "bg-[hsl(var(--border-default))]/50 text-[hsl(var(--fg-dim))]"}`}>
                    <StateIcon state={here.state} className="h-3 w-3" /> {stateLabel(here.state)}
                  </span>
                )}
              </span>
            )}
            {outboxCount > 0 && <span className="rounded bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">{outboxCount} queued offline</span>}
            <span className="ml-auto" />
            <ProjectSwitcher active={activeProject} onMain={onMain} onGoMain={() => { if (mainRef.current) void openThread(mainRef.current); }}
              onContinue={(p) => void continueProject(p)} onNewIn={newInProject} />
            <label className="flex shrink-0 items-center gap-1 text-[10px] text-[hsl(var(--fg-dim))]" title="Choose which brain Celeste uses for new messages">
              <span>Brain</span>
              <select aria-label="Celeste brain" value={selectedBrain} disabled={brainBusy || activeBrain.length === 0}
                onChange={(e) => void chooseBrain(e.target.value)}
                className="max-w-[150px] rounded border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] px-1.5 py-1 text-[11px] text-[hsl(var(--fg-primary))] outline-none focus:border-[hsl(var(--accent-base))] disabled:opacity-60">
                {activeBrain.map((b) => <option key={b.id} value={b.id}>{b.label}{b.unavailable ? ` (${b.unavailable})` : b.status ? ` (${b.status})` : ""}</option>)}
              </select>
            </label>
            {(() => {
              const needs = rows.filter((r) => !r.resolved && r.state === "needs_you" && r.id !== threadId).length;
              const working = rows.filter((r) => r.state === "working" && r.id !== threadId).length;
              return (needs || working) && !showThreads ? (
                <button type="button" onClick={() => setShowThreads(true)} title="Show threads"
                  className={`flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] ${needs ? "bg-amber-400/10 text-amber-400" : "bg-[hsl(var(--accent-base)/0.10)] text-[hsl(var(--accent-base))]"}`}>
                  {needs ? <>{needs} need{needs === 1 ? "s" : ""} you</> : <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {working} working</>}
                </button>
              ) : null;
            })()}
            {threadId && !onMain && (
              <>
                <button type="button" title="Forward this thread to a new thread, a project, or another thread" aria-label="Forward this thread"
                  onClick={() => {
                    const last = [...turns].reverse().find((t): t is AssistantTurn => t.role === "assistant" && !t.from);
                    const firstAsk = turns.find((t): t is Extract<Turn, { role: "user" }> => t.role === "user")?.content ?? "";
                    const reply = last ? last.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("").trim() : "";
                    setForwarding({ text: [`The thread “${here?.title ?? "this thread"}” was asked: ${firstAsk.slice(0, 1500)}`, reply && `Where it got to:\n${reply.slice(-6000)}`].filter(Boolean).join("\n\n"), from: threadId, label: "this thread" });
                  }}
                  className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                  <Forward className="h-4 w-4" /><span className="hidden text-[11px] lg:inline">Forward</span>
                </button>
                {here && !here.project && (
                  <button type="button" onClick={() => void resolveThread(threadId, !here.resolved)} title={here.resolved ? "Move this thread back to Idle" : "Mark this thread resolved. It keeps everything."}
                    aria-label={here.resolved ? "Move back to Idle" : "Mark resolved"}
                    className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
                    {here.resolved ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                  </button>
                )}
              </>
            )}
            <button type="button" onClick={() => void openThread(null)} title="New thread" aria-label="New thread"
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
              onOpen={(u) => { modelOpenedPanel.current = false; setModelOpen(false); setPanelW((w) => Math.max(w, 55)); browser.openUrl(u, "you"); }} onExit={() => learning.setOn(false)}
              onStopWatch={() => browser.setShare(false)}
              models={{ open: modelOpen && browser.open, toggle: () => (modelOpen && browser.open ? closeModel() : openModel()) }} />
          )}

          <div className="relative flex min-h-0 flex-1 flex-col">
          <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6">
              {turns.length === 0 && (learning.on
                ? <LearnEmpty agent={agent} onPick={(s) => void send(s)} onTopic={(t) => { learning.setTopic(t); setPanelW((w) => Math.max(w, 55)); browser.openUrl(t, "you"); }} />
                : <Empty agent={agent} main={onMain} onPick={(s) => void send(s)} onLearn={() => enterLearn()} />)}
              {groupTurns(turns).map((g) =>
                g.kind === "reports"
                  ? <ReportStack key={g.at} reports={g.turns} agent={agent} live={(id) => rows.find((r) => r.id === id)} onLink={openLink} onOpen={(id, project) => openRow({ id, project })}
                      onForward={(t) => setForwarding({ text: replyOf(t), from: threadId ?? undefined, label: "this report", title: t.from?.title })} />
                  : g.turn.role === "user"
                  ? <UserBubble key={`${g.at}-${g.turn.at}`} text={g.turn.content} token={token} onLink={openLink} busy={running}
                      onForward={() => setForwarding({ text: "content" in g.turn ? g.turn.content : "", from: threadId ?? undefined, label: "your message" })}
                      onEdit={threadId ? (t) => void editSent(g.at, t) : undefined}
                      version={g.turn.versions?.length ? { ...versionOf(g.turn), pick: (to) => void pickVersion(g.at, to) } : undefined} />
                  : <AssistantBlock key={g.at} turn={g.turn} live={running && g.at === turns.length - 1} agent={agent} onLink={openLink} onSpeak={voice.readAloud}
                      onRetry={threadId && !running && !g.turn.from && g.at === turns.length - 1 && turns.slice(0, g.at).some((x) => x.role === "user") ? () => regenerate(g.at) : undefined}
                      answered={(turns.slice(g.at + 1).find((x) => x.role === "user") as Extract<Turn, { role: "user" }> | undefined)?.content}
                      onForward={(t) => setForwarding({ text: replyOf(t), from: threadId ?? undefined, label: "this reply" })}
                      onSave={learning.on ? (text) => learning.save(`Notes: ${noteTitle}`, text) : undefined} />,
              )}
              {error && <p className="rounded-md border border-[hsl(var(--status-err)/0.3)] bg-[hsl(var(--status-err-dim))] px-3 py-2 text-xs text-[hsl(var(--status-err))]">{error}</p>}
            </div>
          </div>
          {farUp && (
            <button type="button" onClick={toLatest} aria-label="Jump to the latest message" title="Jump to the latest message"
              className="absolute bottom-3 left-1/2 z-10 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] text-[hsl(var(--fg-secondary))] shadow-lg transition-colors hover:text-[hsl(var(--fg-primary))]">
              <ArrowDown className="h-4 w-4" />
            </button>
          )}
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
                <span className="min-w-0 flex-1">{notice.text}</span>
                {notice.open && (
                  <button type="button" onClick={() => { const id = notice.open!; setNotice(null); openRow({ id, project: runs.runs.find((r) => r.thread_id === id)?.project }); }}
                    className="dense shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[hsl(var(--accent-base))] hover:bg-[hsl(var(--accent-base)/0.10)]">Open</button>
                )}
                <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="dense rounded p-0.5 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]"><X className="h-3 w-3" /></button>
              </div>
            )}
            {running && approval && <ApprovalCard approval={approval} agent={agent} onAnswer={(c) => void answer(c)} />}
            {activeProject && (
              <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] text-[hsl(var(--fg-secondary))]"
                style={{ borderColor: activeProjectInfo ? `hsl(${activeProjectInfo.hue} 70% 55% / 0.45)` : undefined }} aria-label="Project context">
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: activeProjectInfo ? projectDot(activeProjectInfo.hue) : "hsl(var(--fg-dim))" }} />
                <span className="min-w-0 flex-1 truncate">
                  {threadId ? "In" : "New chat in"} <span className="font-semibold text-[hsl(var(--fg-primary))]">{activeProjectInfo?.name ?? "a project"}</span>
                  <span className="text-[hsl(var(--fg-dim))]"> · uses its brief, folder and memory only</span>
                </span>
                {mainId && (
                  <button type="button" onClick={() => void openThread(mainId)} className="dense shrink-0 rounded-md px-1.5 py-0.5 font-medium text-[hsl(var(--accent-base))] hover:bg-[hsl(var(--accent-base)/0.10)]">
                    Back to Main
                  </button>
                )}
              </div>
            )}
            {!learning.on && !activeProject && <WorkingStrip />}
            {running && <NowBar turn={turns[turns.length - 1]} agent={agent} onStop={() => { stop(); voice.stop(); stopAllSpeech(); }} />}
            {queued.length > 0 && (
              <div className="mx-auto mb-2 max-w-3xl space-y-1" aria-label="Waiting to send">
                {queued.map((q, i) => (
                  <div key={i} className="flex items-center gap-2 rounded-xl border border-dashed border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-page))] px-3 py-1.5 text-xs">
                    <Clock3 className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))]" />
                    <span className="min-w-0 flex-1 truncate text-[hsl(var(--fg-secondary))]">{q}</span>
                    <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--fg-dim))]">{i === 0 ? "sends next" : `#${i + 1} in line`}</span>
                  </div>
                ))}
              </div>
            )}
            {!running && voice.speaking && (
              <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2.5 rounded-xl border border-[hsl(var(--accent-base)/0.35)] bg-[hsl(var(--bg-page))] px-3 py-2 text-xs shadow-lg" aria-live="polite">
                <Volume2 className="h-3.5 w-3.5 shrink-0 animate-pulse text-[hsl(var(--accent-base))]" />
                <span className="flex-1"><span className="font-medium text-[hsl(var(--fg-primary))]">{agent}</span><span className="text-[hsl(var(--fg-secondary))]"> is speaking…</span></span>
                <button type="button" onClick={() => { voice.stop(); stopAllSpeech(); }} className="dense shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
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
                placeholder={listening ? "Listening…" : running ? `${agent} is working. Anything you send now goes next.` : onMain ? `Message ${agent}. Real work becomes its own thread.` : activeProject ? `${threadId ? "Reply" : "Start a chat"} in ${activeProjectInfo?.name ?? "this project"}` : threadId ? "Reply in this thread" : `Start a thread with ${agent}`}
                aria-label={`Message ${agent}`}
                data-writing-check=""
                className="max-h-60 min-h-[36px] flex-1 resize-none bg-transparent px-2 py-2 text-sm outline-none placeholder:text-[hsl(var(--fg-dim))]"
              />
              <button type="button" onClick={dictate} title={listening ? "Stop dictation" : "Dictate"} aria-label={listening ? "Stop dictation" : "Dictate"} aria-pressed={listening}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-[hsl(var(--border-default))]/40 ${listening ? "text-red-400" : "text-[hsl(var(--fg-dim))]"}`}>
                <Mic className="h-4 w-4" />
              </button>
              {running && !input.trim() ? (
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
              <WritingAssist ref={assist} box={box} value={input} agent={agent} auth={auth} context={assistContext} />
            </div>
            <p className="mx-auto mt-1.5 max-w-3xl px-1 text-[10px] text-[hsl(var(--fg-dim))]">
              Enter to send{running ? " (it goes next)" : ""} · <span className="font-mono">/thread</span> starts work on its own · <span className="font-mono">/</span> picks a skill · paste or drop a photo · Esc stops a turn
              {panelSeen && !running && (
                <> · <button type="button" onClick={() => browser.setShare(false)} data-slot="composer-panel-seen"
                  title={`Each message you send carries one screenshot of the browser panel as you see it, so ${agent} sees it too. It isn't saved. Click to stop.`}
                  className="inline-flex items-center gap-1 text-cyan-400 hover:underline"><Eye className="inline h-3 w-3" />{agent} sees the panel</button></>
              )}
            </p>
          </form>
        </section>

        {/* Browser panel */}
        {browser.open && (
          <>
            <div role="separator" aria-orientation="vertical" aria-label="Resize browser panel" onPointerDown={startDrag}
              className="hidden w-1 shrink-0 cursor-col-resize bg-[hsl(var(--border-default))] hover:bg-[hsl(var(--accent-base)/0.5)] md:block" />
            <div className="fixed inset-0 z-40 md:static md:z-auto md:min-w-0" style={{ flexBasis: `${panelW}%` }}>
              {learning.on && modelOpen ? (
                <ModelStation token={token} agent={agent} request={modelReq} onClose={closeModel} onState={onModelState}
                  onAsk={(q) => void sendRef.current(q)} voiceOn={voice.enabled}
                  speak={(t) => voice.readAloud(t)} stopSpeech={() => { voice.stop(); stopAllSpeech(); }} />
              ) : (
              <BrowserPanel b={browser} learn={learning.on ? {
                reader: learning.reader,
                setReader: learning.setReader,
                renderReader: (tab) => <ReaderView learning={learning} tab={tab} onLink={(u) => browser.navigate(tab.id, u)} onAsk={askAbout}
                  player={{ slot: browser.slotRef, onRefused: () => browser.refuseVideo(tab.id, false), onOpen: () => void browser.focusWindow(tab.id) }} />,
              } : undefined} agent={agent} onAgentOpen={(url) => {
                const ask = `Open ${url} in your browser and tell me in a sentence or two what's on it.`;
                browser.showScreen();
                // Busy here: it waits its turn, right after the current reply.
                void sendRef.current(ask);
              }} onAsk={(q) => {
                // Ask mode in the address bar: the question goes to the chat, answered with sources.
                void sendRef.current(`${q}

Look this up on the web and answer in a short paragraph or a few bullets, with the source links you used.`);
              }} />
              )}
            </div>
          </>
        )}
      </div>
      {forwarding && (
        <ForwardDialog item={forwarding} rows={rows} token={token} agent={agent} onClose={() => setForwarding(null)}
          onDone={(r) => {
            setForwarding(null);
            setNotice({ text: r.queued ? `Forwarded to ${r.where}. It picks it up as soon as it finishes what it's on.` : `Forwarded to ${r.where}. ${agent} is on it and reports back to Main.`, open: r.threadId });
            void loadThreads();
            void runs.refresh();
          }} />
      )}
    </div>
  );
}

// ---- pieces ------------------------------------------------------------------

function Empty({ agent, main, onPick, onLearn }: { agent: string; main?: boolean; onPick: (s: string) => void; onLearn: () => void }) {
  if (main) return <MainEmpty agent={agent} onPick={onPick} />;
  const picks: { icon: typeof Globe; title: string; prompt: string }[] = [
    { icon: CalendarCheck, title: "Plan my day", prompt: "What's on my plate today?" },
    { icon: Globe, title: "Check a page", prompt: "Pull up localhost:3000 and tell me what you see" },
    { icon: Search, title: "Research", prompt: "Research my top competitor and cite your sources" },
    { icon: Inbox, title: "Triage inbox", prompt: "Go through my inbox and tell me what needs a reply" },
  ];
  return (
    <div className="py-14 text-center">
      <AgentMark size="lg" />
      <p className="mt-4 text-xl font-semibold tracking-tight">A new thread</p>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-[hsl(var(--fg-dim))]">
        Work with {agent} on one thing here. Every tool it uses shows up as a step you can open, and pages it visits open in the browser panel.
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

/** Main before anything's been said: what it's for, and a few ways in. */
function MainEmpty({ agent, onPick }: { agent: string; onPick: (s: string) => void }) {
  const picks: { icon: typeof Globe; title: string; prompt: string }[] = [
    { icon: CalendarCheck, title: "Plan my day", prompt: "What's on my plate today?" },
    { icon: Search, title: "Research, in parallel", prompt: "Research my top three competitors, one thread each, and tell me where we can win" },
    { icon: Inbox, title: "Triage inbox", prompt: "Go through my inbox and tell me what needs a reply" },
    { icon: Layers, title: "Where do things stand?", prompt: "How are my threads going? Lead with anything that needs me." },
  ];
  return (
    <div className="py-12 text-center">
      <AgentMark size="lg" />
      <p className="mt-4 text-xl font-semibold tracking-tight">Main</p>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-[hsl(var(--fg-dim))]">
        Talk to {agent} here like a chief of staff. Quick asks get answered right away. Real work becomes its own thread that runs in parallel and reports back here.
      </p>
      <ol className="mx-auto mt-6 grid max-w-xl gap-2 text-left text-xs text-[hsl(var(--fg-secondary))] sm:grid-cols-3">
        {[
          ["Ask", "Say what you need, as many things as you like."],
          ["It splits the work", `${agent} starts a named thread for each real piece.`],
          ["Threads report back", "Results and questions land here. Needs you comes first."],
        ].map(([t, d], i) => (
          <li key={t} className="rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-3">
            <span className="font-mono text-[10px] text-[hsl(var(--accent-base))]">0{i + 1}</span>
            <span className="mt-0.5 block font-medium text-[hsl(var(--fg-primary))]">{t}</span>
            <span className="block text-[hsl(var(--fg-dim))]">{d}</span>
          </li>
        ))}
      </ol>
      <div className="mx-auto mt-4 grid max-w-xl gap-2 text-left sm:grid-cols-2">
        {picks.map(({ icon: Icon, title, prompt }) => (
          <button key={prompt} type="button" onClick={() => onPick(prompt)}
            className="group flex items-start gap-3 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-3 text-left transition-colors hover:border-[hsl(var(--accent-base)/0.4)] hover:bg-[hsl(var(--accent-base)/0.04)]">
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

type TurnGroup = { kind: "turn"; turn: Turn; at: number } | { kind: "reports"; turns: AssistantTurn[]; at: number };

/** Reports from threads that land back to back read as one status update. */
function groupTurns(turns: Turn[]): TurnGroup[] {
  const out: TurnGroup[] = [];
  turns.forEach((t, i) => {
    const last = out[out.length - 1];
    if (t.role === "assistant" && t.from) {
      if (last?.kind === "reports") last.turns.push(t);
      else out.push({ kind: "reports", turns: [t], at: i });
    } else out.push({ kind: "turn", turn: t, at: i });
  });
  return out;
}

const replyOf = (t: AssistantTurn) => t.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("").trim();

/**
 * Threads reporting back to Main. Several at once read as one status post,
 * with what needs you first; each opens its thread, and long ones fold.
 */
function ReportStack({ reports, agent, live, onLink, onOpen, onForward }: {
  reports: AssistantTurn[]; agent: string; onLink: (u: string) => void;
  /** Where each thread stands now: a report that asked something may have been answered since. */
  live: (id: string) => Row | undefined;
  onOpen: (id: string, project?: string) => void; onForward: (t: AssistantTurn) => void;
}) {
  const stateOf = (t: AssistantTurn) => reportState(t, t.from ? live(t.from.thread) : undefined).state;
  const rank = (t: AssistantTurn) => ({ needs_you: 0, failed: 1, working: 2 } as Record<string, number>)[stateOf(t)] ?? 3;
  const sorted = [...reports].sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  const needs = reports.filter((t) => stateOf(t) === "needs_you").length;
  const failed = reports.filter((t) => stateOf(t) === "failed").length;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <AgentMark />
        <span className="text-xs font-medium text-[hsl(var(--fg-secondary))]">{agent}</span>
        <span className="text-[11px] text-[hsl(var(--fg-dim))]">
          {reports.length === 1 ? "· a thread reported back" : `· ${reports.length} threads reported back${needs ? `, ${needs} need${needs === 1 ? "s" : ""} you` : ""}${failed ? `, ${failed} didn't finish` : ""}`}
        </span>
      </div>
      <div className="overflow-hidden rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))]">
        {sorted.map((t, i) => <ReportRow key={`${t.from?.thread}-${t.at}`} t={t} now={t.from ? live(t.from.thread) : undefined} first={i === 0} onLink={onLink} onOpen={onOpen} onForward={onForward} />)}
      </div>
    </div>
  );
}

/** Where a report stands: one that asked something may have been answered since, and its thread moved on. */
function reportState(t: AssistantTurn, now?: Row): { movedOn: boolean; state: Row["state"] } {
  const f = t.from;
  const movedOn = !!f?.asks && !!now && now.state !== "needs_you" && now.updated > t.at + 1000;
  const state: Row["state"] = movedOn ? now!.state : f?.asks ? "needs_you" : t.status === "error" ? "failed" : "done";
  return { movedOn, state };
}

function ReportRow({ t, now, first, onLink, onOpen, onForward }: {
  t: AssistantTurn; now?: Row; first: boolean; onLink: (u: string) => void; onOpen: (id: string, project?: string) => void; onForward: (t: AssistantTurn) => void;
}) {
  const text = replyOf(t);
  const long = text.length > 420;
  const [open, setOpen] = useState(!long || !!t.from?.asks);
  const { projects } = useRefs();
  const f = t.from!;
  const project = f.project ? projects.find((p) => p.id === f.project) : undefined;
  const { movedOn, state } = reportState(t, now);
  return (
    <div className={`${first ? "" : "border-t border-[hsl(var(--border-default))]"} ${state === "needs_you" ? "bg-amber-400/[0.04]" : ""}`}>
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <StateIcon state={state} />
        <button type="button" onClick={() => onOpen(f.thread, f.project)} className="min-w-0 truncate text-left text-[13px] font-semibold text-[hsl(var(--fg-primary))] hover:underline">
          {f.title}
        </button>
        {project && <span className="shrink-0 truncate text-[10px] text-[hsl(var(--fg-dim))]">in {project.name}</span>}
        <span className={`shrink-0 rounded-full px-1.5 py-px text-[9.5px] font-medium ${state === "needs_you" ? "bg-amber-400/15 text-amber-400" : state === "failed" ? "bg-[hsl(var(--status-err-dim))] text-[hsl(var(--status-err))]" : state === "working" ? "bg-[hsl(var(--accent-base)/0.12)] text-[hsl(var(--accent-base))]" : "bg-[hsl(var(--status-ok)/0.12)] text-[hsl(var(--status-ok))]"}`}>
          {stateLabel(state)}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <button type="button" onClick={() => onForward(t)} title="Forward this report" aria-label="Forward this report"
            className="rounded p-1 text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]"><Forward className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => onOpen(f.thread, f.project)}
            className="dense flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[hsl(var(--accent-base))] hover:bg-[hsl(var(--accent-base)/0.10)]">
            {state === "needs_you" ? "Reply in thread" : "Open thread"} <ChevronRight className="h-3 w-3" />
          </button>
        </span>
      </div>
      <div className="px-3 pb-2.5 pl-9 pt-1">
        {text ? (
          <div className={open ? "" : "relative max-h-24 overflow-hidden"}>
            <DecideIn.Provider value={f.thread}><DecisionAnswered.Provider value={movedOn ? "__thread" : null}><Markdown text={text} onLink={onLink} /></DecisionAnswered.Provider></DecideIn.Provider>
            {!open && <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[hsl(var(--bg-surface))] to-transparent" />}
          </div>
        ) : <p className="text-xs text-[hsl(var(--fg-dim))]">{t.error ?? "No summary came back."}</p>}
        {long && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1 text-[11px] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
            {open ? "Show less" : "Show the whole report"}
          </button>
        )}
      </div>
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

/** The part of a sent message you typed, and the lines the page added (attached files, the page you were reading). */
function splitSent(text: string): { typed: string; kept: string[] } {
  const lines = text.split("\n");
  const added = (l: string) => ATTACH_RE.test(l) || l === ATTACH_NOTE || READING_RE.test(l) || SHOT_RE.test(l);
  // An edit sends text only, so the screenshot line doesn't carry over to the edited message.
  return { typed: lines.filter((l) => !added(l)).join("\n").trim(), kept: lines.filter((l) => added(l) && !SHOT_RE.test(l)) };
}

/** An edited message keeps the files and page that went with the original. */
function rejoinSent(typed: string, original: string): string {
  return [typed.trim(), ...splitSent(original).kept].join("\n");
}

export function UserBubble({ text, token, onLink, onEdit, onForward, busy, version }: {
  text: string; token: string; onLink: (u: string) => void;
  onForward?: () => void;
  /** Editing is on (the Chat page): save the new text, and the reply starts again from it. */
  onEdit?: (typed: string) => void;
  /** A reply is streaming: no editing or switching versions until it ends. */
  busy?: boolean;
  /** An edited message: which version is on screen, how many there are, and how to show another. */
  version?: { index: number; count: number; pick: (to: number) => void };
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const editBox = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = editBox.current;
    if (!editing || !el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [editing, draft]);
  const startEdit = () => {
    setDraft(splitSent(text).typed);
    setEditing(true);
    setTimeout(() => { const el = editBox.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 0);
  };
  // A reply that starts while you edit (a queued message, a decision you picked) can't be cut: Save waits for it.
  const save = () => {
    if (busy || !draft.trim() || !onEdit) return;
    setEditing(false);
    if (draft.trim() !== splitSent(text).typed) onEdit(draft);
  };
  if (editing) {
    return (
      <div className="flex flex-col items-end gap-1.5">
        <div className="w-full max-w-[85%] rounded-2xl border border-[hsl(var(--accent-base)/0.5)] bg-[hsl(var(--bg-elevated))] p-2">
          <textarea ref={editBox} value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} aria-label="Edit your message"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditing(false); }
              else if (e.key === "Enter" && (e.ctrlKey || e.metaKey || !e.shiftKey)) { e.preventDefault(); save(); }
            }}
            className="block w-full resize-none bg-transparent px-1.5 py-1 text-sm text-[hsl(var(--fg-primary))] outline-none" />
          <div className="flex items-center justify-end gap-1.5 pt-1">
            <span className="mr-auto px-1 text-[10px] text-[hsl(var(--fg-dim))]">{busy ? "Wait for the reply to finish to save." : "Enter to save · Shift+Enter for a new line · Esc to cancel"}</span>
            <button type="button" onClick={() => setEditing(false)}
              className="dense rounded-md px-2.5 py-1 text-xs text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--border-default))]/40">Cancel</button>
            <button type="button" onClick={save} disabled={busy || !draft.trim()}
              className="dense rounded-md bg-[hsl(var(--accent-base))] px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40">Save</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="group flex flex-col items-end gap-1">
      <SentMessage text={text} token={token} onLink={onLink} />
      {(onForward || onEdit || (version && version.count > 1)) && (
        <div className="flex items-center gap-0.5 text-[hsl(var(--fg-dim))]">
          {version && version.count > 1 && (
            <span className="flex items-center gap-0.5 text-[11px]" aria-label={`Version ${version.index + 1} of ${version.count}`}>
              <button type="button" disabled={busy || version.index === 0} onClick={() => version.pick(version.index - 1)} title="Earlier version" aria-label="Earlier version"
                className="dense rounded p-0.5 hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] disabled:opacity-30"><ChevronLeft className="h-3.5 w-3.5" /></button>
              <span className="font-mono tabular-nums">{version.index + 1}/{version.count}</span>
              <button type="button" disabled={busy || version.index >= version.count - 1} onClick={() => version.pick(version.index + 1)} title="Later version" aria-label="Later version"
                className="dense rounded p-0.5 hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] disabled:opacity-30"><ChevronRight className="h-3.5 w-3.5" /></button>
            </span>
          )}
          <span className="dense opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"><CopyButton text={splitSent(text).typed} compact /></span>
          {onForward && (
            <button type="button" onClick={onForward} title="Forward this message to a thread or project" aria-label="Forward this message"
              className="dense rounded p-1 opacity-0 transition-opacity hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] focus-visible:opacity-100 group-hover:opacity-100">
              <Forward className="h-3.5 w-3.5" />
            </button>
          )}
          {onEdit && !busy && (
            <button type="button" onClick={startEdit} title="Edit this message" aria-label="Edit this message"
              className="dense rounded p-1 opacity-0 transition-opacity hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))] focus-visible:opacity-100 group-hover:opacity-100">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Copy a message's text, with a moment of "Copied". */
function CopyButton({ text, compact }: { text: string; compact?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); }
    catch {
      // Clipboard API refused (no focus, old WebView): the textarea trick still works.
      const t = document.createElement("textarea");
      t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
      document.body.appendChild(t); t.select();
      try { document.execCommand("copy"); } finally { t.remove(); }
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <button type="button" onClick={() => void copy()} title={done ? "Copied" : "Copy"} aria-label={done ? "Copied" : "Copy"} data-slot="copy"
      className={`dense flex w-fit items-center gap-1 rounded-md ${compact ? "p-1" : "px-1.5 py-0.5"} text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]`}>
      {done ? <Check className="h-3 w-3 text-[hsl(var(--accent-base))]" /> : <Copy className="h-3 w-3" />}
      {!compact && (done ? "Copied" : "Copy")}
    </button>
  );
}

function SentMessage({ text, token, onLink }: { text: string; token: string; onLink: (u: string) => void }) {
  // Attached files travel as "[Attached image #id: path]" lines; show them as thumbnails instead.
  const lines = text.split("\n");
  const files = lines.map((l) => ATTACH_RE.exec(l)).filter((m): m is RegExpExecArray => !!m);
  // Learning Station: "[Reading: url]" becomes a chip, and "> " lines are a highlighted passage.
  const reading = lines.map((l) => READING_RE.exec(l)?.[1]).find(Boolean);
  const shot = lines.some((l) => SHOT_RE.test(l));
  const rest = lines.filter((l) => !ATTACH_RE.test(l) && l !== ATTACH_NOTE && !READING_RE.test(l) && !SHOT_RE.test(l));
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
      {shot && (
        <span title="This message carried one screenshot of the browser panel as you saw it. The picture isn't kept."
          className="dense flex max-w-[85%] items-center gap-1 rounded-full px-2 py-0.5 text-[10px] text-[hsl(var(--fg-dim))]" data-slot="sent-panel-shot">
          <Camera className="h-3 w-3 shrink-0" /><span className="truncate">with a screenshot of the panel</span>
        </span>
      )}
    </div>
  );
}

export function AssistantBlock({ turn, live, agent, onLink, onSpeak, onSave, onForward, onRetry, answered }: {
  turn: AssistantTurn; live: boolean; agent: string; onLink: (u: string) => void; onSpeak?: (text: string) => void;
  /** Ask again: a fresh reply to the same message (the old one stays as an earlier version). */
  onRetry?: () => void;
  /** What you said next, so a decision card in this reply shows how you answered. */
  answered?: string;
  /** Send this reply on: to a new thread, a project, or another thread. */
  onForward?: (turn: AssistantTurn) => void;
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
          ? <DecisionAnswered.Provider key={g.at} value={answered ?? null}><Markdown text={linkProjects(g.text, projects)} onLink={onLink} /></DecisionAnswered.Provider>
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
      {!streaming && (lastIsText || onRetry) && (
        <div className="dense flex items-center gap-1" data-slot="reply-actions">
          {lastIsText && <CopyButton text={replyOf(turn)} />}
          {onRetry && (
            <button type="button" onClick={onRetry} title="Ask again for a fresh reply. This one stays: flip back with the arrows on your message."
              data-slot="reply-retry"
              className="dense flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
              <RotateCcw className="h-3 w-3" /> {turn.status === "error" || turn.status === "stopped" || cutOff ? "Try again" : "Retry"}
            </button>
          )}
          {onSpeak && lastIsText && (
            <button type="button" onClick={() => onSpeak(turn.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n"))}
              className="dense flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
              <Volume2 className="h-3 w-3" /> Read aloud
            </button>
          )}
          {onForward && lastIsText && (
            <button type="button" onClick={() => onForward(turn)} title="Forward this reply to a new thread, a project, or another thread"
              className="dense flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[hsl(var(--fg-dim))] hover:bg-[hsl(var(--border-default))]/40 hover:text-[hsl(var(--fg-primary))]">
              <Forward className="h-3 w-3" /> Forward
            </button>
          )}
          {onSave && lastIsText && (
            <SaveNoteButton text={turn.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n\n")} title="" onSave={(_, t) => onSave(t)} />
          )}
          {turn.status === "done" && <TurnMetaLine runId={turn.runId} usage={turn.usage} />}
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

/** Get your attention when a command needs a yes: notification if the tab is hidden, plus a soft chime that waits for Celeste to finish talking. */
function approvalAlert(a: Approval, agent: string) {
  try {
    if (document.hidden && "Notification" in window && Notification.permission === "granted") {
      // While she's talking, no system sound on top of her: the queued chime follows when she's done.
      new Notification(`${agent} needs your OK`, { body: a.description || a.command?.slice(0, 140) || "A command is waiting for approval.", tag: `approval-${a.request_id ?? ""}`, silent: speechBusy() });
    }
  } catch { /* not supported */ }
  playChime(`chime:approval:${a.request_id ?? Date.now()}`);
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
function NowBar({ turn, agent, onStop }: { turn?: Turn; agent: string; onStop: () => void }) {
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

