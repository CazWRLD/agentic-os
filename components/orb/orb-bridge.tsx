"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Orbit } from "lucide-react";

/**
 * The main OS window's side of the floating orb. The orb opens the OS on a given page
 * ("Continue in Chat", a running task) by posting on this channel just before it
 * brings the window back.
 */
export function OrbBridge() {
  const router = useRouter();
  useEffect(() => {
    let ch: BroadcastChannel | null = null;
    try { ch = new BroadcastChannel("aos-orb"); } catch { return; }
    ch.onmessage = (e: MessageEvent<{ type?: string; path?: string }>) => {
      if (e.data?.type === "navigate" && e.data.path?.startsWith("/")) router.push(e.data.path);
    };
    return () => ch?.close();
  }, [router]);
  return null;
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
      onClick={() => void fetch("/api/orb", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ cmd: "fold" }) })}
      title={`Fold into the ${agent} orb (Ctrl+Alt+C)`}
      aria-label={`Fold into the ${agent} orb`}
      className="flex h-8 w-8 items-center justify-center rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] text-[hsl(var(--fg-dim))] transition-colors hover:border-[hsl(var(--border-strong))] hover:text-[hsl(var(--fg-secondary))]"
    >
      <Orbit className="h-3.5 w-3.5" />
    </button>
  );
}
