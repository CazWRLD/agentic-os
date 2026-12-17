"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { kickerFor } from "@/lib/kicker";

/**
 * The "// group / page" line above every page title, without touching the pages: it finds the
 * page's first title in <main> and tags it (data-kicker); app/globals.css draws the line and, in
 * the terminal looks, the VT323 title with its block cursor. Chat is left alone (its only
 * headings live inside the Learning Station reader).
 */
function tag(kicker: string): boolean {
  const h = document.querySelector<HTMLHeadingElement>("main h1");
  if (!h || h.closest("[data-no-kicker]") || /bg-clip-text|font-mono/.test(h.className)) return !!h;
  if (h.dataset.kicker !== kicker) h.dataset.kicker = kicker;
  return true;
}

export function PageKicker() {
  const path = usePathname() || "/";
  useEffect(() => {
    if (path.startsWith("/chat") || path.startsWith("/orb")) return;
    const kicker = kickerFor(path);
    if (tag(kicker)) return;
    // Client-rendered pages draw their title a moment later: watch until it shows up, then stop.
    const main = document.querySelector("main");
    if (!main) return;
    let raf = 0;
    const mo = new MutationObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; if (tag(kicker)) mo.disconnect(); });
    });
    mo.observe(main, { childList: true, subtree: true });
    const stop = setTimeout(() => mo.disconnect(), 15_000);
    return () => { mo.disconnect(); clearTimeout(stop); if (raf) cancelAnimationFrame(raf); };
  }, [path]);
  return null;
}
