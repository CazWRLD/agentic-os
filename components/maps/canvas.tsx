"use client";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import "./maps.css";

/**
 * The canvas under both maps. Drag to move, wheel or pinch to zoom, arrows and + - 0 from the
 * keyboard. The view is remembered per map. `--k` (the zoom) is set on the content, so titles
 * can grow as you zoom out and stay readable.
 */
export type CanvasHandle = {
  fit: () => void;
  /** Bring an element (by its data-node id) into the middle, zooming in enough to read it. */
  focus: (id: string) => void;
};
type View = { x: number; y: number; k: number };
const MIN = 0.08, MAX = 2.5;
const clampK = (k: number) => Math.max(MIN, Math.min(MAX, k));

export const MapCanvas = forwardRef<CanvasHandle, { storageKey: string; label: string; insetRight?: number; onBackground?: () => void; children: ReactNode }>(
  function MapCanvas({ storageKey, label, insetRight = 0, onBackground, children }, ref) {
    const box = useRef<HTMLDivElement>(null);
    const world = useRef<HTMLDivElement>(null);
    const view = useRef<View>({ x: 0, y: 0, k: 1 });
    // On a phone the side panel sits at the bottom instead, so it takes no width.
    const inset = useRef(0);
    const narrow = () => (box.current?.clientWidth ?? 1000) < 700;
    inset.current = narrow() ? 0 : insetRight;
    const panelOpen = useRef(false);
    panelOpen.current = insetRight > 0;
    const [pct, setPct] = useState(100);
    const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

    const put = useCallback((v: View, glide = false) => {
      view.current = v;
      const w = world.current, b = box.current;
      if (!w || !b) return;
      w.classList.toggle("map-glide", glide);
      w.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
      w.style.setProperty("--k", String(v.k));
      const dot = 26 * v.k * (v.k < 0.35 ? 4 : v.k < 0.7 ? 2 : 1);
      b.style.backgroundSize = `${dot}px ${dot}px`;
      b.style.backgroundPosition = `${v.x}px ${v.y}px`;
      setPct(Math.round(v.k * 100));
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => { try { localStorage.setItem(storageKey, JSON.stringify(v)); } catch { /* private window */ } }, 300);
    }, [storageKey]);

    const fit = useCallback((glide = true) => {
      const b = box.current, w = world.current;
      if (!b || !w || !w.offsetWidth) return;
      const W = b.clientWidth - inset.current, H = b.clientHeight, pad = 36;
      // On a phone a whole map would be too small to read, so it opens on the top middle instead.
      const k = clampK(Math.max(Math.min((W - pad * 2) / w.offsetWidth, (H - pad * 2 - 40) / w.offsetHeight, 1), W < 700 ? 0.42 : 0));
      put({ k, x: (W - w.offsetWidth * k) / 2, y: Math.max(pad + (W < 700 ? 76 : 40), (H - w.offsetHeight * k) / 2 + 20) }, glide);
    }, [put]);

    const zoomAt = useCallback((px: number, py: number, factor: number, glide = false) => {
      const { x, y, k } = view.current;
      const nk = clampK(k * factor);
      put({ k: nk, x: px - ((px - x) / k) * nk, y: py - ((py - y) / k) * nk }, glide);
    }, [put]);
    const zoomMiddle = (f: number) => { const b = box.current; if (b) zoomAt((b.clientWidth - inset.current) / 2, b.clientHeight / 2, f, true); };

    useImperativeHandle(ref, () => ({
      fit: () => fit(true),
      focus: (id) => {
        const b = box.current, w = world.current;
        const el = w?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);
        if (!b || !w || !el) return;
        const { x, y, k } = view.current;
        const r = el.getBoundingClientRect(), br = b.getBoundingClientRect();
        const cx = (r.left - br.left + r.width / 2 - x) / k, cy = (r.top - br.top + r.height / 2 - y) / k;
        const nk = Math.max(k, 0.85);
        put({ k: nk, x: (b.clientWidth - inset.current) / 2 - cx * nk, y: b.clientHeight * (panelOpen.current && narrow() ? 0.26 : 0.5) - cy * nk }, true);
      },
    }), [fit, put]);

    // First paint: where you left it, else the whole map.
    useLayoutEffect(() => {
      try {
        const v = JSON.parse(localStorage.getItem(storageKey) ?? "null") as View | null;
        if (v && [v.x, v.y, v.k].every(Number.isFinite)) { put({ ...v, k: clampK(v.k) }); return; }
      } catch { /* fall through to fit */ }
      fit(false);
    }, [fit, put, storageKey]);

    // Wheel needs a non-passive listener to keep the page itself from scrolling.
    useEffect(() => {
      const b = box.current;
      if (!b) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const r = b.getBoundingClientRect();
        if (e.shiftKey) return put({ ...view.current, x: view.current.x - (e.deltaX || e.deltaY) });
        const step = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
        zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-Math.max(-160, Math.min(160, step)) * (e.ctrlKey ? 0.01 : 0.0016)));
      };
      b.addEventListener("wheel", onWheel, { passive: false });
      return () => b.removeEventListener("wheel", onWheel);
    }, [put, zoomAt]);

    const pointers = useRef(new Map<number, { x: number; y: number }>());
    const moved = useRef(false);
    const start = useRef({ x: 0, y: 0 });
    const down = (e: React.PointerEvent) => {
      if (e.button > 1 || (e.target as HTMLElement).closest("[data-no-pan]")) return;
      if (!pointers.current.size) { moved.current = false; start.current = { x: e.clientX, y: e.clientY }; }
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    const move = (e: React.PointerEvent) => {
      const was = pointers.current.get(e.pointerId);
      if (!was) return;
      if (!moved.current) {
        if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) < 5) return;
        moved.current = true;
        box.current?.setPointerCapture(e.pointerId);
      }
      const now = { x: e.clientX, y: e.clientY };
      const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
      pointers.current.set(e.pointerId, now);
      if (other) {
        const r = box.current!.getBoundingClientRect();
        const before = Math.hypot(was.x - other.x, was.y - other.y) || 1;
        zoomAt((now.x + other.x) / 2 - r.left, (now.y + other.y) / 2 - r.top, Math.hypot(now.x - other.x, now.y - other.y) / before);
      } else put({ ...view.current, x: view.current.x + now.x - was.x, y: view.current.y + now.y - was.y });
    };
    const up = (e: React.PointerEvent) => { pointers.current.delete(e.pointerId); };

    const key = (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
      const v = view.current;
      const pan = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
      if (pan) put({ ...v, x: v.x + pan[0], y: v.y + pan[1] }, true);
      else if (e.key === "+" || e.key === "=") zoomMiddle(1.25);
      else if (e.key === "-") zoomMiddle(0.8);
      else if (e.key === "0") fit();
      else return;
      e.preventDefault();
    };

    return (
      <div className="map-frame">
        <div
          ref={box} className="map-canvas" tabIndex={0} role="group" aria-label={`${label}. Arrow keys move, plus and minus zoom, zero shows everything.`}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}
          onClickCapture={(e) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); moved.current = false; } }}
          onClick={(e) => { if (!(e.target as HTMLElement).closest("[data-node]")) onBackground?.(); }}
        >
          <div ref={world} className="map-world">{children}</div>
        </div>
        <div className="map-zoom dense" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoomMiddle(0.8)} aria-label="Zoom out"><Minus /></button>
          <span aria-live="off">{pct}%</span>
          <button type="button" onClick={() => zoomMiddle(1.25)} aria-label="Zoom in"><Plus /></button>
          <button type="button" onClick={() => fit()} aria-label="Show the whole map" title="Show the whole map (0)"><Maximize2 /></button>
        </div>
      </div>
    );
  },
);
