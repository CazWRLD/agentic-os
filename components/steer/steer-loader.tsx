"use client";

import dynamic from "next/dynamic";

/** Steer loads only when its page opens, client-side (it keeps its session in localStorage). */
const SteerStation = dynamic(() => import("./steer-station").then((m) => m.SteerStation), {
  ssr: false,
  loading: () => <div className="p-6 font-mono text-sm text-[hsl(var(--fg-dim))]">loading steer…</div>,
});

export function SteerLoader({ token }: { token: string }) {
  return <SteerStation token={token} />;
}
