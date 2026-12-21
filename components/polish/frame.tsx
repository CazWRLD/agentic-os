"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { framed } from "@/lib/polish/types";

/** One version of the screen. No scripts, nothing from the internet; readable from here so it can be measured. */
export function Frame({ html, width, height, title, onReady, style, hidden }: { html: string; width: number; height: number; title: string; onReady?: (d: Document) => void; style?: CSSProperties; hidden?: boolean }) {
  const doc = useMemo(() => framed(html), [html]);
  return (
    <iframe className="po-frame" sandbox="allow-same-origin" srcDoc={doc} title={title} tabIndex={-1} aria-hidden={hidden}
      style={{ width, height, ...style }} onLoad={(e) => { const d = e.currentTarget.contentDocument; if (d?.body) onReady?.(d); }} />
  );
}

/** Fits a screen of a fixed size into the room there is. */
export function Fit({ width, height, children, byWidth }: { width: number; height: number; children: ReactNode; byWidth?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [k, setK] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setK(byWidth ? el.clientWidth / width : Math.min(el.clientWidth / width, el.clientHeight / height, 1.5));
    fit();
    const o = new ResizeObserver(fit);
    o.observe(el);
    return () => o.disconnect();
  }, [width, height, byWidth]);
  return (
    <div ref={box} className="po-fit">
      <div className="po-sheet" style={{ width: width * k, height: height * k, ["--k" as string]: k, visibility: k ? undefined : "hidden" }}>{children}</div>
    </div>
  );
}
