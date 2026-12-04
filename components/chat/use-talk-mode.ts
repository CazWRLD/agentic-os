"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { makeRecognizer, type Rec } from "@/components/voice/voice-dock";
import { bargeIn, setHearing } from "@/components/voice/speech";

const KEY = "aos.chat.talk";
/** How long you can pause mid-thought before what you said is sent. */
const SILENCE_MS = 2200;

/**
 * Talk mode for the Chat page: a hands-free conversation, like the voice dock.
 *
 * While on, the mic listens whenever the assistant is idle. When you stop
 * talking, what you said is sent as a message. The mic pauses while a turn
 * runs and while the reply is read aloud, so it never hears the assistant.
 * The choice is remembered per browser. Speech-to-text is the browser's Web
 * Speech API (Chrome/Edge).
 */
export function useTalkMode(opts: {
  /** True while a turn streams or the reply is being spoken. */
  busy: boolean;
  /** Something is in the text box: don't talk over typing. */
  typing: boolean;
  send: (text: string) => void;
  onError: (msg: string) => void;
}) {
  const [on, setOn] = useState(false);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [tick, setTick] = useState(0); // bumps to re-arm the mic after silence
  const rec = useRef<Rec | null>(null);
  const said = useRef(""); // final text so far, kept across recognizer restarts
  const quiet = useRef<ReturnType<typeof setTimeout> | null>(null);
  const o = useRef(opts);
  o.current = opts;

  useEffect(() => {
    try { setOn(localStorage.getItem(KEY) === "1"); } catch { /* starts off */ }
  }, []);

  const drop = useCallback(() => {
    const r = rec.current;
    rec.current = null;
    r?.abort();
    if (quiet.current) clearTimeout(quiet.current);
    quiet.current = null;
    said.current = "";
    setListening(false);
    setHeard("");
    setHearing(false);
  }, []);

  const listen = useCallback(() => {
    if (rec.current) return;
    const r = makeRecognizer();
    if (!r) {
      setOn(false);
      o.current.onError("Talk mode needs Chrome or Edge. Type instead.");
      return;
    }
    r.continuous = true; // don't let the browser cut you off at the first pause
    rec.current = r;
    const finish = () => {
      quiet.current = null;
      const q = said.current.trim();
      const cur = rec.current;
      rec.current = null;
      said.current = "";
      cur?.abort();
      setListening(false);
      setHeard("");
      setHearing(false);
      if (q) o.current.send(q);
    };
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) said.current = (said.current + " " + res[0].transcript).trim();
        else interim += res[0].transcript;
      }
      setHeard((said.current + " " + interim).trim());
      // The user is talking: nothing else speaks over them (barge-in), and heads-ups wait.
      if (!o.current.busy) { bargeIn(); setHearing(true); }
      // Send only after a real pause, not the first breath.
      if (quiet.current) clearTimeout(quiet.current);
      quiet.current = setTimeout(finish, SILENCE_MS);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") {
        rec.current = null;
        setOn(false);
        try { localStorage.setItem(KEY, "0"); } catch { /* not remembered */ }
        o.current.onError(`Talk mode is off: mic ${e.error.replace(/-/g, " ")}.`);
      }
    };
    r.onend = () => {
      if (rec.current !== r) return;
      rec.current = null;
      // The browser ended on its own. Keep what was said and keep listening;
      // the silence timer decides when to send.
      if (quiet.current) { setTick((t) => t + 1); return; }
      setListening(false);
      setHeard("");
      if (said.current) finish();
      else setTick((t) => t + 1);
    };
    setListening(true);
    try { r.start(); } catch { rec.current = null; setListening(false); }
  }, []);

  // On and idle: listen. Busy, typing or off: release the mic.
  useEffect(() => {
    if (on && !opts.busy && !opts.typing) {
      const t = setTimeout(listen, rec.current ? 0 : 300);
      return () => clearTimeout(t);
    }
    if (rec.current) drop();
  }, [on, opts.busy, opts.typing, tick, listen, drop]);

  const toggle = useCallback(() => {
    setOn((v) => {
      try { localStorage.setItem(KEY, v ? "0" : "1"); } catch { /* not remembered */ }
      if (!v) bargeIn(); // turning talk mode on means "I want to talk": stop speaking so the mic can open
      return !v;
    });
  }, []);

  useEffect(() => () => { rec.current?.abort(); if (quiet.current) clearTimeout(quiet.current); setHearing(false); }, []);
  return { on, toggle, listening, heard };
}
