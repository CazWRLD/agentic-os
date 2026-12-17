"use client";

/**
 * Steer: scrub through a live AI story and steer what comes next.
 *
 * - The knob is how many words you've read. Forward reveals words the model already wrote (300 are kept
 *   ready ahead); back throws away everything past the knob and writes a fresh future once you stop.
 * - Attention boxes pin phrases the next words should build on (AI-suggested, or your selection).
 * - Vectors are story dimensions offered live for this story (tone, tension, focus…), each with a value
 *   and a strength. After each passage the model checks which sentence delivered which vector.
 *
 * Interaction design after Chuanqi Sun's Spaceship IDE (MIT). Everything is keyboard-driven.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  MAX_CONTROLS,
  MAX_LEADS,
  boxFromRange,
  countWords,
  endsSentence,
  firstWords,
  leadOf,
  positionOfOption,
  optionIndexAt,
  sentencesOf,
  strengthLevelOf,
  valueOf,
  wordsOf,
  type Box,
  type Control,
  type Dimension,
  type Lead,
  type Realization,
} from "@/lib/steer/core";
import { PageHeader } from "@/components/page-header";

const BUFFER_WORDS = 300;
const REST_MS = 450;
const RETRY_MS = 1000;
const MAX_RETRY_MS = 16000;
const PLAY_MS = 110;
const PIN_CONFIDENCE = 0.6;
const STORE_KEY = "darkhorse_steer_v1";

const OPENINGS = [
  "It was a dark and stormy night when the wind howled through the cracked windows of the old lighthouse.",
  "There was an old legend about a forest that never slept, where the trees whispered secrets to anyone brave enough to listen.",
  "The last train out of the city left at 3:14, and Mara was the only passenger who knew why it never arrived.",
  "At 2 a.m. the terminal printed a line nobody had typed:",
];

type Info = { simulated: boolean; provider: string; model: string; available: string[]; keyNames: string[] };
type Pin = { start: number; end: number; label: string; confidence: number; control: string };
type Timing = { startedAt: number; firstAt?: number; lastAt?: number; words: number };
type Saved = { opening: string; text: string; knob: number; openingWords: number; boxes: Box[]; controls: Control[]; pins: Pin[] };

const controlKey = (c: Control) => c.dimension.name;
const pct = (n: number) => `${Math.round(n * 100)}%`;

export function SteerStation({ token }: { token: string }) {
  const headers = useMemo(() => ({ authorization: `Bearer ${token}`, "content-type": "application/json" }), [token]);

  // ---- engine state lives in refs (read by async loops); `bump` re-renders
  const textRef = useRef("");
  const knobRef = useRef(0);
  const openingWordsRef = useRef(0);
  const boxesRef = useRef<Box[]>([]);
  const controlsRef = useRef<Control[]>([]);
  const pinsRef = useRef<Pin[]>([]);
  const activeRef = useRef<AbortController | null>(null);
  const genIdRef = useRef(0);
  const heldRef = useRef(false);
  const restTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const retryAtRef = useRef(0);
  const retryMsRef = useRef(RETRY_MS);
  const timingRef = useRef<Timing | null>(null);
  const realizeAbort = useRef<AbortController | null>(null);
  const frame = useRef<number | undefined>(undefined);

  const [, setTick] = useState(0);
  const bump = useCallback(() => {
    if (frame.current !== undefined) return;
    // One render per frame while streaming; rAF stalls in a hidden window, so fall back to a timer there.
    const run = () => {
      frame.current = undefined;
      setTick((t) => t + 1);
    };
    frame.current = document.hidden ? (setTimeout(run, 50) as unknown as number) : requestAnimationFrame(run);
  }, []);

  const [started, setStarted] = useState(false);
  const [opening, setOpening] = useState(OPENINGS[1]);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [menu, setMenu] = useState<Dimension[] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [help, setHelp] = useState(false);
  const readerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLSpanElement>(null);

  // ---------------------------------------------------------------- steering snapshot

  const steering = useCallback((): { leads: Lead[]; controls: Control[] } => {
    const words = wordsOf(textRef.current);
    const leads = boxesRef.current
      .filter((b) => b.keyword + b.after < knobRef.current)
      .map((b) => leadOf(words, b))
      .filter((l): l is Lead => !!l);
    return { leads, controls: controlsRef.current };
  }, []);

  // ---------------------------------------------------------------- realization check

  const realize = useCallback(
    async (fromWord: number) => {
      const controls = controlsRef.current;
      if (!controls.length) return;
      const words = wordsOf(textRef.current);
      const ranges = sentencesOf(words).filter(([, b]) => b >= fromWord && endsSentence(words[b].text)).slice(0, 8);
      if (!ranges.length) return;
      const lastWord = ranges[ranges.length - 1][1] + 1;
      const snapshot = firstWords(textRef.current, lastWord);
      const sentence = ([a, b]: [number, number]) => words.slice(a, b + 1).map((w) => w.text).join(" ");
      realizeAbort.current?.abort();
      const ctrl = (realizeAbort.current = new AbortController());
      try {
        const r = await fetch("/api/steer", {
          method: "POST",
          headers,
          signal: ctrl.signal,
          body: JSON.stringify({
            op: "realize",
            context: firstWords(textRef.current, ranges[0][0]).slice(-4000),
            sentences: ranges.map(sentence),
            controls,
          }),
        });
        const j = (await r.json()) as { results?: Realization[]; error?: string };
        // The knob went back past these sentences (or a new future replaced them): drop the stale check.
        if (countWords(textRef.current) < lastWord || firstWords(textRef.current, lastWord) !== snapshot) return;
        if (!r.ok) throw new Error(j.error || `realize ${r.status}`);
        const fresh: Pin[] = (j.results ?? [])
          .filter((x) => x.confidence >= PIN_CONFIDENCE && controls[x.control])
          .map((x) => ({
            start: ranges[x.sentence][0],
            end: ranges[x.sentence][1],
            label: `${controls[x.control].dimension.name}: ${valueOf(controls[x.control])}`,
            confidence: x.confidence,
            control: controlKey(controls[x.control]),
          }));
        const total = countWords(textRef.current);
        const keep = pinsRef.current.filter((p) => p.end < total && !fresh.some((f) => f.start === p.start && f.control === p.control));
        pinsRef.current = [...keep, ...fresh].sort((a, b) => a.start - b.start);
        bump();
      } catch (e) {
        if (!ctrl.signal.aborted) setError(`check: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [headers, bump],
  );

  // ---------------------------------------------------------------- generation

  const generateRef = useRef<() => void>(() => {});

  const ensureBuffer = useCallback(() => {
    if (activeRef.current || heldRef.current || !textRef.current) return;
    const buffer = countWords(textRef.current) - knobRef.current;
    if (buffer >= BUFFER_WORDS) return;
    const wait = retryAtRef.current - Date.now();
    if (wait > 0) {
      setTimeout(() => ensureBuffer(), wait + 10);
      return;
    }
    generateRef.current();
  }, []);

  const generate = useCallback(async () => {
    if (activeRef.current) return;
    const ctrl = new AbortController();
    activeRef.current = ctrl;
    genIdRef.current++;
    const prefix = textRef.current;
    const fromWord = countWords(prefix);
    const timing: Timing = { startedAt: performance.now(), words: 0 };
    timingRef.current = timing;
    const { leads, controls } = steering();
    bump();
    let added = 0;
    try {
      const r = await fetch("/api/steer", { method: "POST", headers, signal: ctrl.signal, body: JSON.stringify({ op: "continue", prefix, leads, controls }) });
      if (!r.ok || !r.body) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error || `HTTP ${r.status}`);
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done || ctrl.signal.aborted) break;
        const nul = value.indexOf("\u0000");
        const chunk = nul === -1 ? value : value.slice(0, nul);
        if (chunk) {
          const now = performance.now();
          if (timing.firstAt === undefined) timing.firstAt = now;
          else timing.words += countWords(chunk);
          timing.lastAt = now;
          textRef.current += chunk;
          added += countWords(chunk);
          bump();
        }
        if (nul !== -1) throw new Error(value.slice(nul + 1));
      }
      if (!ctrl.signal.aborted) {
        setError(null);
        if (added) retryMsRef.current = RETRY_MS;
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (activeRef.current === ctrl) {
        activeRef.current = null;
        if (!ctrl.signal.aborted) {
          if (!added) {
            retryAtRef.current = Date.now() + retryMsRef.current;
            retryMsRef.current = Math.min(MAX_RETRY_MS, retryMsRef.current * 2);
          }
          if (added && controls.length) void realize(fromWord);
          ensureBuffer();
        }
        bump();
      }
    }
  }, [headers, steering, bump, realize, ensureBuffer]);
  generateRef.current = () => void generate();

  /** Throws away everything past the knob (and any request writing it). */
  const cutFuture = useCallback(() => {
    activeRef.current?.abort();
    activeRef.current = null;
    realizeAbort.current?.abort();
    textRef.current = firstWords(textRef.current, knobRef.current);
    const total = knobRef.current;
    pinsRef.current = pinsRef.current.filter((p) => p.end < total);
    boxesRef.current = boxesRef.current.filter((b) => b.keyword + b.after < total);
  }, []);

  /** Cut now, write a fresh future once things rest. */
  const invalidate = useCallback(() => {
    cutFuture();
    heldRef.current = true;
    clearTimeout(restTimer.current);
    restTimer.current = setTimeout(() => {
      heldRef.current = false;
      retryAtRef.current = 0;
      ensureBuffer();
    }, REST_MS);
    bump();
  }, [cutFuture, ensureBuffer, bump]);

  const setKnob = useCallback(
    (next: number) => {
      const total = countWords(textRef.current);
      const n = Math.max(openingWordsRef.current, Math.min(total, Math.round(next)));
      if (n === knobRef.current) return;
      if (n < knobRef.current) {
        knobRef.current = n;
        invalidate();
        return;
      }
      knobRef.current = n;
      ensureBuffer();
      bump();
    },
    [invalidate, ensureBuffer, bump],
  );

  // ---------------------------------------------------------------- session

  const start = useCallback(
    (seed: string) => {
      const text = seed.trim().replace(/[ \t]+$/gm, "");
      if (!text) return;
      cutFuture();
      textRef.current = text;
      openingWordsRef.current = knobRef.current = countWords(text);
      boxesRef.current = [];
      controlsRef.current = [];
      pinsRef.current = [];
      retryAtRef.current = 0;
      setStarted(true);
      setError(null);
      ensureBuffer();
      bump();
    },
    [cutFuture, ensureBuffer, bump],
  );

  const reset = useCallback(() => {
    cutFuture();
    textRef.current = "";
    knobRef.current = openingWordsRef.current = 0;
    boxesRef.current = [];
    controlsRef.current = [];
    pinsRef.current = [];
    setPlaying(false);
    setMenu(null);
    setStarted(false);
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {}
  }, [cutFuture]);

  // restore + provider info
  useEffect(() => {
    fetch("/api/steer", { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Info | null) => j && setInfo(j))
      .catch(() => {});
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || "null") as Saved | null;
      if (s && typeof s.text === "string" && s.text) {
        setOpening(s.opening || OPENINGS[1]);
        textRef.current = s.text;
        openingWordsRef.current = s.openingWords || 0;
        knobRef.current = Math.min(countWords(s.text), s.knob || 0);
        boxesRef.current = Array.isArray(s.boxes) ? s.boxes : [];
        controlsRef.current = Array.isArray(s.controls) ? s.controls : [];
        pinsRef.current = Array.isArray(s.pins) ? s.pins : [];
        setStarted(true);
        ensureBuffer();
        bump();
      }
    } catch {}
    return () => {
      activeRef.current?.abort();
      activeRef.current = null;
      realizeAbort.current?.abort();
      clearTimeout(restTimer.current);
      if (frame.current !== undefined) {
        cancelAnimationFrame(frame.current);
        clearTimeout(frame.current);
        frame.current = undefined; // refs survive a remount (Strict Mode / Fast Refresh): don't leave bump() stuck
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // save (debounced), whatever re-rendered
  const text = textRef.current;
  const knob = knobRef.current;
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => {
      try {
        const saved: Saved = {
          opening,
          text: textRef.current,
          knob: knobRef.current,
          openingWords: openingWordsRef.current,
          boxes: boxesRef.current,
          controls: controlsRef.current,
          pins: pinsRef.current,
        };
        localStorage.setItem(STORE_KEY, JSON.stringify(saved));
      } catch {}
    }, 800);
    return () => clearTimeout(t);
  }, [started, opening, text, knob]);

  // an opened vector menu takes focus (arrow/tab through it, or press its number)
  useEffect(() => {
    if (menu) menuRef.current?.querySelector("button")?.focus();
  }, [menu]);

  // keep the caret in view while scrubbing or playing
  useEffect(() => {
    caretRef.current?.scrollIntoView({ block: "nearest" });
  }, [knob]);

  // the reader takes focus when a story starts, so the arrow keys work at once
  useEffect(() => {
    if (started) readerRef.current?.focus();
  }, [started]);

  // autoplay: reveal a word every PLAY_MS
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setKnob(knobRef.current + 1), PLAY_MS);
    return () => clearInterval(id);
  }, [playing, setKnob]);

  // ---------------------------------------------------------------- attention boxes

  const suggestBoxes = useCallback(async () => {
    const shown = firstWords(textRef.current, knobRef.current);
    if (!shown) return;
    setBusy("finding key phrases…");
    try {
      const r = await fetch("/api/steer", { method: "POST", headers, body: JSON.stringify({ op: "attention", text: shown }) });
      const j = (await r.json()) as { boxes?: Box[]; error?: string };
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      const add = (j.boxes ?? []).filter((b) => b.keyword + b.after < knobRef.current && !boxesRef.current.some((x) => x.keyword === b.keyword));
      if (add.length) {
        boxesRef.current = [...boxesRef.current, ...add].slice(-MAX_LEADS);
        invalidate();
      }
      setError(add.length ? null : "no new key phrases found");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, [headers, invalidate]);

  const pinSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) {
      setError("select some words in the story first, then press P");
      return;
    }
    const idx = (n: Node) => {
      const el = (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement)?.closest("[data-w]");
      return el ? Number(el.getAttribute("data-w")) : NaN;
    };
    const a = idx(sel.anchorNode);
    const b = idx(sel.focusNode);
    if (Number.isNaN(a) || Number.isNaN(b)) return;
    const box = boxFromRange(wordsOf(textRef.current), Math.min(a, knobRef.current - 1), Math.min(b, knobRef.current - 1));
    sel.removeAllRanges();
    if (!box || box.before + box.after > 11) {
      setError("pick a shorter phrase (up to 12 words)");
      return;
    }
    boxesRef.current = [...boxesRef.current.filter((x) => x.keyword !== box.keyword), box].slice(-MAX_LEADS);
    setError(null);
    invalidate();
  }, [invalidate]);

  const removeBox = useCallback(
    (i: number) => {
      boxesRef.current = boxesRef.current.filter((_, j) => j !== i);
      invalidate();
    },
    [invalidate],
  );

  // ---------------------------------------------------------------- vectors

  const openMenu = useCallback(async () => {
    if (controlsRef.current.length >= MAX_CONTROLS) {
      setError(`up to ${MAX_CONTROLS} vectors`);
      return;
    }
    setBusy("reading the story for vectors…");
    try {
      const { leads } = steering();
      const r = await fetch("/api/steer", {
        method: "POST",
        headers,
        body: JSON.stringify({ op: "dimensions", text: firstWords(textRef.current, knobRef.current), leads, taken: controlsRef.current.map(controlKey) }),
      });
      const j = (await r.json()) as { dimensions?: Dimension[]; error?: string };
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setMenu(j.dimensions?.length ? j.dimensions : null);
      if (!j.dimensions?.length) setError("no more vectors to offer");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, [headers, steering]);

  const addControl = useCallback(
    (d: Dimension) => {
      controlsRef.current = [...controlsRef.current, { dimension: d, position: d.kind === "choice" ? positionOfOption(d.options.length, 0) : 0.5, strength: 0.5 }];
      setMenu(null);
      invalidate();
      requestAnimationFrame(() => document.getElementById(`steer-ctl-${d.name}`)?.focus());
    },
    [invalidate],
  );

  const updateControl = useCallback(
    (name: string, patch: Partial<Pick<Control, "position" | "strength">>) => {
      controlsRef.current = controlsRef.current.map((c) => (c.dimension.name === name ? { ...c, ...patch } : c));
      invalidate();
    },
    [invalidate],
  );

  const removeControl = useCallback(
    (name: string) => {
      controlsRef.current = controlsRef.current.filter((c) => c.dimension.name !== name);
      pinsRef.current = pinsRef.current.filter((p) => p.control !== name);
      invalidate();
    },
    [invalidate],
  );

  // ---------------------------------------------------------------- keyboard

  const words = useMemo(() => wordsOf(text), [text]);
  const sentences = useMemo(() => sentencesOf(words), [words]);

  const jumpSentence = useCallback(
    (dir: 1 | -1) => {
      const k = knobRef.current;
      const ends = sentences.map(([, b]) => b + 1);
      const next = dir > 0 ? ends.find((e) => e > k) ?? words.length : [...ends].reverse().find((e) => e < k) ?? openingWordsRef.current;
      setKnob(next);
    },
    [sentences, words.length, setKnob],
  );

  useEffect(() => {
    if (!started) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      if (e.key === "Escape" && menu) {
        setMenu(null);
        readerRef.current?.focus();
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      const inReader = t === readerRef.current || t === document.body || !t;
      switch (e.key) {
        case "ArrowRight":
        case "ArrowLeft":
          if (!inReader) return;
          e.preventDefault();
          if (e.shiftKey) jumpSentence(e.key === "ArrowRight" ? 1 : -1);
          else setKnob(knobRef.current + (e.key === "ArrowRight" ? 1 : -1));
          return;
        case "Home":
          if (!inReader) return;
          e.preventDefault();
          setKnob(openingWordsRef.current);
          return;
        case "End":
          if (!inReader) return;
          e.preventDefault();
          setKnob(countWords(textRef.current));
          return;
        case " ":
          if (!inReader) return;
          e.preventDefault();
          setPlaying((p) => !p);
          return;
        case "a":
          e.preventDefault();
          void suggestBoxes();
          return;
        case "p":
          e.preventDefault();
          pinSelection();
          return;
        case "v":
          e.preventDefault();
          void openMenu();
          return;
        case "r":
          e.preventDefault();
          invalidate();
          return;
        case "?":
          setHelp((h) => !h);
          return;
      }
      if (menu && /^[1-9]$/.test(e.key)) {
        const d = menu[Number(e.key) - 1];
        if (d) addControl(d);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [started, menu, jumpSentence, setKnob, suggestBoxes, pinSelection, openMenu, invalidate, addControl]);

  // ---------------------------------------------------------------- render data

  const total = words.length;
  const buffer = Math.max(0, total - knob);
  const timing = timingRef.current;
  const generating = !!activeRef.current;
  const rate = timing?.firstAt !== undefined && timing.lastAt !== undefined && timing.lastAt > timing.firstAt ? (timing.words * 1000) / (timing.lastAt - timing.firstAt) : undefined;
  const latency = timing?.firstAt !== undefined ? timing.firstAt - timing.startedAt : undefined;
  const boxes = boxesRef.current;
  const controls = controlsRef.current;
  const pins = pinsRef.current.filter((p) => p.end < knob);

  const wordMarks = useMemo(() => {
    const marks = new Map<number, { shade: number; keyword: boolean; boxStart?: number }>();
    boxes.forEach((b, i) => {
      for (let w = b.keyword - b.before; w <= b.keyword + b.after; w++) {
        const m = marks.get(w) ?? { shade: 0, keyword: false };
        m.shade++;
        if (w === b.keyword) m.keyword = true;
        if (w === b.keyword - b.before) m.boxStart = i + 1;
        marks.set(w, m);
      }
    });
    return marks;
  }, [boxes]);

  const pinAt = useMemo(() => {
    const m = new Map<number, Pin[]>();
    pins.forEach((p) => m.set(p.end, [...(m.get(p.end) ?? []), p]));
    return m;
  }, [pins]);
  const pinnedWord = (i: number) => pins.some((p) => i >= p.start && i <= p.end);

  const nodes: ReactNode[] = [];
  if (started) {
    let prevEnd = 0;
    for (let i = 0; i < Math.min(knob, total); i++) {
      const w = words[i];
      if (w.start > prevEnd) nodes.push(text.slice(prevEnd, w.start));
      prevEnd = w.end;
      const m = wordMarks.get(i);
      const opening = i < openingWordsRef.current;
      nodes.push(
        <span
          key={i}
          data-w={i}
          className={[
            m ? "bg-[hsl(var(--accent-dim))]" : "",
            m && m.shade > 1 ? "bg-[hsl(var(--accent-base)/0.28)]" : "",
            m?.keyword ? "underline decoration-[hsl(var(--accent-base))] underline-offset-[3px]" : "",
            pinnedWord(i) ? "text-[hsl(var(--status-warn))]" : "",
            opening ? "text-[hsl(var(--fg-primary))]" : "",
          ].join(" ")}
        >
          {m?.boxStart && <sup className="mr-0.5 select-none text-[10px] text-[hsl(var(--accent-base))]">[{m.boxStart}</sup>}
          {w.text}
        </span>,
      );
      for (const p of pinAt.get(i) ?? [])
        nodes.push(
          <span key={`pin-${i}-${p.control}`} className="ml-1 select-none whitespace-nowrap rounded-sm border border-[hsl(var(--status-warn)/0.6)] px-1 text-[11px] text-[hsl(var(--status-warn))]">
            ◉ {p.label} {pct(p.confidence)}
          </span>,
        );
    }
  }

  // ---------------------------------------------------------------- UI

  const btn = "dense rounded-sm border border-[hsl(var(--border-strong))] px-2 py-0.5 text-[12px] text-[hsl(var(--fg-secondary))] hover:bg-[hsl(var(--accent-dim))] focus:outline-none focus-visible:ring-1 focus-visible:ring-[hsl(var(--accent-base))] disabled:opacity-40";

  return (
    <div className="flex min-h-[calc(100vh-3rem)] flex-col font-mono text-[hsl(var(--fg-secondary))]">
      <div className="border-b border-[hsl(var(--border-default))] px-4 pt-4">
        <PageHeader
          kicker="WRITE · REALTIME"
          title="Steer"
          sub="Scrub a live story, pin what matters, steer what comes next."
          right={
            <>
              <span className="text-[11px] text-[hsl(var(--fg-dim))]" title={info?.simulated ? `Add one of ${info.keyNames.join(", ")} to the Hermes .env for live text` : undefined}>
                {info ? (info.simulated ? "◌ offline simulator" : `● ${info.provider} · ${info.model}`) : "…"}
              </span>
              {started && (
                <div className="dense flex gap-2">
                  <button className={btn} onClick={() => setHelp((h) => !h)} aria-expanded={help}>
                    keys ?
                  </button>
                  <button className={btn} onClick={reset}>
                    new story
                  </button>
                </div>
              )}
            </>
          }
        />
      </div>


      {!started ? (
        <section className="mx-auto w-full max-w-3xl px-4 py-8">
          <label htmlFor="steer-opening" className="mb-2 block text-[12px] text-[hsl(var(--fg-dim))]">
            OPENING — write the first line, or pick one
          </label>
          <textarea
            id="steer-opening"
            value={opening}
            onChange={(e) => setOpening(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                start(opening);
              }
            }}
            rows={4}
            autoFocus
            className="w-full resize-y rounded-sm border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-surface))] p-3 text-[14px] leading-6 text-[hsl(var(--fg-primary))] outline-none focus:border-[hsl(var(--accent-base))]"
          />
          <div className="dense mt-2 flex flex-wrap gap-2">
            {OPENINGS.map((o) => (
              <button key={o} className={btn} onClick={() => setOpening(o)} title={o}>
                {o.slice(0, 34)}…
              </button>
            ))}
          </div>
          <div className="dense mt-4 flex items-center gap-3">
            <button className={btn + " border-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]"} onClick={() => start(opening)} disabled={!opening.trim()}>
              start ⏎ (ctrl+enter)
            </button>
            {info?.simulated && (
              <span className="text-[11px] text-[hsl(var(--status-warn))]">
                No fast model key found, so the text is a lorem simulator. Add CEREBRAS_API_KEY (fastest), GROQ_API_KEY or OPENROUTER_API_KEY to the Hermes .env.
              </span>
            )}
          </div>
        </section>
      ) : (
        <div className="flex flex-1 flex-col gap-4 px-4 py-4 lg:flex-row">
          {/* reader */}
          <section className="min-w-0 flex-1">
            <div
              ref={readerRef}
              tabIndex={0}
              role="slider"
              aria-label="Story knob: words read. Arrows move a word, shift+arrows a sentence, space plays."
              aria-valuemin={openingWordsRef.current}
              aria-valuemax={total}
              aria-valuenow={knob}
              className="max-h-[62vh] min-h-[40vh] overflow-y-auto whitespace-pre-wrap rounded-sm border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-page))] p-4 text-[14px] leading-7 outline-none focus:border-[hsl(var(--border-strong))]"
            >
              {nodes}
              <span ref={caretRef} aria-hidden className={`ml-0.5 inline-block w-[0.6em] ${generating && buffer === 0 ? "animate-pulse" : "animate-[pulse_1.2s_ease-in-out_infinite]"} bg-[hsl(var(--accent-base))] text-transparent`}>
                ▌
              </span>
              {buffer > 0 && <span className="ml-2 select-none text-[11px] text-[hsl(var(--fg-dim))]">+{buffer} ready →</span>}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <button className={btn} onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>
                {playing ? "❚❚ pause" : "▶ play"}
              </button>
              <input
                type="range"
                aria-label="Knob position in words"
                min={openingWordsRef.current}
                max={Math.max(total, openingWordsRef.current)}
                value={knob}
                onChange={(e) => setKnob(Number(e.target.value))}
                className="h-2 flex-1 accent-[hsl(var(--accent-base))]"
              />
              <span className="w-24 text-right text-[11px] text-[hsl(var(--fg-dim))]">
                {knob}/{total}w
              </span>
            </div>
            {(error || busy) && <p className={`mt-2 text-[12px] ${error ? "text-[hsl(var(--status-err))]" : "text-[hsl(var(--fg-dim))]"}`}>{busy ?? `! ${error}`}</p>}
            {help && (
              <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-0.5 rounded-sm border border-[hsl(var(--border-default))] p-3 text-[11px] text-[hsl(var(--fg-secondary))] sm:grid-cols-3">
                <span>← → one word</span>
                <span>shift+← → one sentence</span>
                <span>home / end</span>
                <span>space play / pause</span>
                <span>a suggest key phrases</span>
                <span>p pin selected words</span>
                <span>v add a vector (1-9 picks)</span>
                <span>r rewrite the future</span>
                <span>esc close menu</span>
                <span className="col-span-full mt-1 text-[hsl(var(--fg-dim))]">Going back discards the text past the knob; a fresh future is written when you stop.</span>
              </div>
            )}
          </section>

          {/* steering rail */}
          <aside className="w-full shrink-0 space-y-4 lg:w-80">
            <section aria-labelledby="steer-boxes">
              <div className="mb-1 flex items-center gap-2">
                <h2 id="steer-boxes" className="text-[12px] tracking-wider text-[hsl(var(--accent-base))]">
                  ATTENTION [{boxes.length}]
                </h2>
                <div className="dense ml-auto flex gap-1">
                  <button className={btn} onClick={() => void suggestBoxes()} disabled={!!busy} title="Suggest key phrases (a)">
                    suggest a
                  </button>
                  <button className={btn} onMouseDown={(e) => e.preventDefault()} onClick={pinSelection} title="Pin the selected words (p)">
                    pin p
                  </button>
                </div>
              </div>
              {boxes.length === 0 ? (
                <p className="text-[11px] text-[hsl(var(--fg-dim))]">No key phrases. Suggest some, or select words in the story and pin them; the next words build on them.</p>
              ) : (
                <ul className="space-y-1">
                  {boxes.map((b, i) => {
                    const l = leadOf(words, b);
                    return (
                      <li key={`${b.keyword}-${i}`} className="dense flex items-start gap-2 text-[12px]">
                        <span className="text-[hsl(var(--accent-base))]">[{i + 1}</span>
                        <span className="flex-1 text-[hsl(var(--fg-secondary))]">
                          {l ? (
                            <>
                              {l.before}
                              <u className="decoration-[hsl(var(--accent-base))]">{l.keyword}</u>
                              {l.after}
                            </>
                          ) : (
                            "…"
                          )}
                        </span>
                        <button className={btn + " px-1.5"} onClick={() => removeBox(i)} aria-label={`Remove key phrase ${i + 1}`}>
                          ×
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section aria-labelledby="steer-vectors">
              <div className="mb-1 flex items-center gap-2">
                <h2 id="steer-vectors" className="text-[12px] tracking-wider text-[hsl(var(--accent-base))]">
                  VECTORS [{controls.length}]
                </h2>
                <button className={btn + " ml-auto"} onClick={() => void openMenu()} disabled={!!busy || controls.length >= MAX_CONTROLS} title="Add a vector (v)">
                  + vector v
                </button>
              </div>
              {menu && (
                <div ref={menuRef} role="menu" aria-label="Pick a vector" className="mb-2 space-y-1 rounded-sm border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-surface))] p-2">
                  {menu.map((d, i) => (
                    <button key={d.name} role="menuitem" className={btn + " block w-full text-left"} onClick={() => addControl(d)}>
                      <span className="text-[hsl(var(--accent-base))]">{i + 1}</span> {d.name}: <span className="text-[hsl(var(--fg-secondary))]">{d.kind === "scale" ? `${d.low} ↔ ${d.high}` : d.options.join(" | ")}</span>
                    </button>
                  ))}
                  <button className={btn + " w-full"} onClick={() => setMenu(null)}>
                    cancel esc
                  </button>
                </div>
              )}
              {controls.length === 0 && !menu && <p className="text-[11px] text-[hsl(var(--fg-dim))]">No vectors. Add one to set the tone, tension, focus or pace of what comes next. Options are read from this story.</p>}
              <ul className="space-y-2">
                {controls.map((c) => (
                  <ControlCard key={c.dimension.name} c={c} btn={btn} onChange={updateControl} onRemove={removeControl} realized={pinsRef.current.filter((p) => p.control === c.dimension.name).length} />
                ))}
              </ul>
            </section>
          </aside>
        </div>
      )}

      {/* status line */}
      <footer className="mt-auto flex flex-wrap gap-x-4 border-t border-[hsl(var(--border-default))] px-4 py-1 text-[11px] text-[hsl(var(--fg-dim))]" aria-live="off">
        <span className={generating ? "text-[hsl(var(--accent-base))]" : ""} title="stream rate">
          » {rate !== undefined ? Math.round(rate) : "—"}
          <small>w/s</small>
        </span>
        <span title="latency to first chunk">
          ▼ {latency !== undefined ? Math.round(latency) : "—"}
          <small>ms</small>
        </span>
        <span title="words shown, + written past the knob">
          ¶ {knob} <small>+{buffer}</small>
        </span>
        <span>box {boxes.length}</span>
        <span>steer {controls.length}</span>
        <span>pin {pins.length}</span>
        <span className="ml-auto">{generating ? "writing…" : heldRef.current ? "waiting for the knob to rest" : "idle"}</span>
      </footer>
    </div>
  );
}

function ControlCard({
  c,
  btn,
  onChange,
  onRemove,
  realized,
}: {
  c: Control;
  btn: string;
  onChange: (name: string, patch: Partial<Pick<Control, "position" | "strength">>) => void;
  onRemove: (name: string) => void;
  realized: number;
}) {
  const d = c.dimension;
  const name = d.name;
  return (
    <li className="rounded-sm border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] p-2 text-[12px]">
      <div className="flex items-baseline gap-2">
        <span className="text-[hsl(var(--status-warn))]">{name}:</span>
        <span className="text-[hsl(var(--status-warn))]">{valueOf(c)}</span>
        <span className="text-[hsl(var(--fg-dim))]">· {strengthLevelOf(c.strength)}</span>
        {realized > 0 && <span className="text-[hsl(var(--status-warn))]" title="sentences that delivered this vector">◉{realized}</span>}
        <button className={btn + " dense ml-auto px-1.5"} onClick={() => onRemove(name)} aria-label={`Remove vector ${name}`}>
          ×
        </button>
      </div>
      {d.kind === "scale" ? (
        <label className="mt-1 block">
          <span className="flex justify-between text-[10px] text-[hsl(var(--fg-dim))]">
            <span>{d.low}</span>
            <span>{d.high}</span>
          </span>
          <input
            id={`steer-ctl-${name}`}
            type="range"
            min={0}
            max={100}
            value={Math.round(c.position * 100)}
            onChange={(e) => onChange(name, { position: Number(e.target.value) / 100 })}
            aria-label={`${name}: ${d.low} to ${d.high}`}
            className="h-2 w-full accent-[hsl(var(--status-warn))]"
          />
        </label>
      ) : (
        <div role="radiogroup" aria-label={name} className="dense mt-1 flex flex-wrap gap-1">
          {d.options.map((o, i) => {
            const on = optionIndexAt(d.options.length, c.position) === i;
            return (
              <button
                key={o}
                id={i === 0 ? `steer-ctl-${name}` : undefined}
                role="radio"
                aria-checked={on}
                className={btn + (on ? " border-[hsl(var(--status-warn))] bg-[hsl(var(--status-warn-dim))] text-[hsl(var(--status-warn))]" : "")}
                onClick={() => onChange(name, { position: positionOfOption(d.options.length, i) })}
              >
                {o}
              </button>
            );
          })}
        </div>
      )}
      <label className="mt-1 flex items-center gap-2 text-[10px] text-[hsl(var(--fg-dim))]">
        strength
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(c.strength * 100)}
          onChange={(e) => onChange(name, { strength: Number(e.target.value) / 100 })}
          aria-label={`${name} strength`}
          className="h-2 flex-1 accent-[hsl(var(--status-warn))]"
        />
        {pct(c.strength)}
      </label>
    </li>
  );
}
