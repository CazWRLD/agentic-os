"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Orbit } from "lucide-react";

type OrbState = { running?: boolean; seq?: number; fold_seq?: number; unfold_seq?: number; prefs?: { enabled?: boolean } };

const FOLD_MS = 260;   // matches FOLD_HOLD in scripts/orb.py
const GROW_MS = 420;

/** Where the OS folds into: the Celeste ring on screen, or the middle of the window. */
function ringSpot() {
  const el = document.querySelector<HTMLElement>("[data-aos-ring]");
  const r = el?.getBoundingClientRect();
  if (r && r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) {
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, size: r.width, ring: true };
  }
  return { cx: innerWidth / 2, cy: innerHeight / 2, size: 0, ring: false };
}

function setBody(style: Partial<CSSStyleDeclaration> | null) {
  const b = document.body.style;
  if (!style) {
    b.transition = b.transform = b.transformOrigin = b.opacity = b.filter = b.willChange = "";
    return;
  }
  Object.assign(b, style);
}

/** The OS shrinks into its ring; the controller then lifts the floating orb off that spot. */
function playFold() {
  const s = ringSpot();
  setBody({
    willChange: "transform, opacity",
    transformOrigin: `${s.cx + scrollX}px ${s.cy + scrollY}px`,
    transition: `transform ${FOLD_MS}ms cubic-bezier(.55,0,.8,.2), opacity ${FOLD_MS}ms ease-in, filter ${FOLD_MS}ms ease-in`,
  });
  requestAnimationFrame(() => setBody({ transform: "scale(0.06)", opacity: "0", filter: "blur(6px)" }));
  // The window is hidden by now; put the page back so nothing is left shrunk if the fold never happens.
  window.setTimeout(() => setBody(null), FOLD_MS + 700);
  return s;
}

let growTimer = 0;
/** The floating orb has landed on the ring: grow the OS back out of it as the window shows. */
function prepareGrow() {
  window.clearTimeout(growTimer);
  const s = ringSpot();
  setBody({
    transition: "none",
    willChange: "transform, opacity",
    transformOrigin: `${s.cx + scrollX}px ${s.cy + scrollY}px`,
    transform: "scale(0.06)",
    opacity: "0",
    filter: "blur(6px)",
  });
  const grow = () => {
    document.removeEventListener("visibilitychange", onVis);
    window.clearTimeout(growTimer);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      setBody({
        transition: `transform ${GROW_MS}ms cubic-bezier(.16,1,.3,1), opacity ${GROW_MS * 0.7}ms ease-out, filter ${GROW_MS}ms ease-out`,
        transform: "scale(1)", opacity: "1", filter: "blur(0px)",
      });
      growTimer = window.setTimeout(() => setBody(null), GROW_MS + 60);
      // the ring the orb just landed on flares once
      const ring = document.querySelector<HTMLElement>("[data-aos-ring]");
      if (ring) { ring.classList.remove("aos-ring-land"); void ring.offsetWidth; ring.classList.add("aos-ring-land"); }
    }));
  };
  const onVis = () => { if (document.visibilityState === "visible") grow(); };
  if (document.visibilityState === "visible") {
    // still shown (rare): wait for focus to come back, or just grow shortly
    growTimer = window.setTimeout(grow, 600);
  } else {
    document.addEventListener("visibilitychange", onVis);
    growTimer = window.setTimeout(grow, 4000);   // never stay hidden
  }
}

/**
 * The main OS window's side of the floating orb.
 * - The orb opens the OS on a given page ("Continue in Chat", a running task) by posting on
 *   the "aos-orb" channel just before it brings the window back.
 * - It folds the OS (Celeste ring click, top bar button, Ctrl+Alt+C) with a shrink into the ring,
 *   and grows the OS back out of the ring when the orb flies home into it.
 */
export function OrbBridge({ token }: { token: string }) {
  const router = useRouter();
  const [on, setOn] = useState(false);

  useEffect(() => {
    let ch: BroadcastChannel | null = null;
    try { ch = new BroadcastChannel("aos-orb"); } catch { return; }
    ch.onmessage = (e: MessageEvent<{ type?: string; path?: string }>) => {
      if (e.data?.type === "navigate" && e.data.path?.startsWith("/")) router.push(e.data.path);
    };
    return () => ch?.close();
  }, [router]);

  useEffect(() => {
    const auth = { authorization: `Bearer ${token}` };
    let stop = false;
    let busy = false;
    const fold = async () => {
      if (busy) return;
      busy = true;
      const s = playFold();
      const ring = s.ring ? { cx: s.cx, cy: s.cy, size: s.size, dpr: devicePixelRatio || 1, vw: innerWidth, vh: innerHeight } : null;
      const r = await fetch("/api/orb", {
        method: "POST", headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ cmd: "fold", from_page: true, ring }),
      }).catch(() => null);
      if (!r?.ok) setBody(null);
      window.setTimeout(() => { busy = false; }, 800);
    };
    const onFold = () => void fold();
    window.addEventListener("aos-fold", onFold);

    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
    (async () => {
      let seq = 0, foldSeq = -1, unfoldSeq = -1;
      while (!stop) {
        try {
          const r = await fetch(`/api/orb?b=1&wait=${seq}`, { headers: auth, cache: "no-store" });
          const d = (await r.json()) as OrbState;
          const running = !!d.running && d.prefs?.enabled !== false;
          setOn(running);
          document.documentElement.toggleAttribute("data-aos-orb", running);
          if (!d.running || !d.seq) { await sleep(4000); continue; }
          if (foldSeq >= 0 && (d.fold_seq ?? 0) > foldSeq) void fold();
          if (unfoldSeq >= 0 && (d.unfold_seq ?? 0) > unfoldSeq) prepareGrow();
          foldSeq = d.fold_seq ?? 0;
          unfoldSeq = d.unfold_seq ?? 0;
          seq = d.seq;
        } catch { await sleep(5000); }
      }
    })();
    return () => { stop = true; window.removeEventListener("aos-fold", onFold); };
  }, [token]);

  useEffect(() => { if (!on) document.documentElement.removeAttribute("data-aos-orb"); }, [on]);
  return null;
}

/** Ask the OS to fold into the orb (the bridge plays the animation and tells the controller). */
export function foldIntoOrb() {
  window.dispatchEvent(new Event("aos-fold"));
}

/** Top bar button: fold the OS into the orb. Shown only when the desktop app runs the orb. */
export function FoldToOrb({ token, agent }: { token: string; agent: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    fetch("/api/orb?wait=0", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => r.json()).then((d: { running?: boolean; prefs?: { enabled?: boolean } }) => setOn(!!d.running && d.prefs?.enabled !== false))
      .catch(() => setOn(false));
  }, [token]);
  if (!on) return null;
  return (
    <button
      type="button"
      onClick={foldIntoOrb}
      aria-label={`Fold into the ${agent} orb (Ctrl+Alt+C)`}
      className="flex h-8 w-8 items-center justify-center rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] text-[hsl(var(--fg-dim))] transition-colors hover:border-[hsl(var(--border-strong))] hover:text-[hsl(var(--fg-secondary))]"
    >
      <Orbit className="h-3.5 w-3.5" />
    </button>
  );
}
