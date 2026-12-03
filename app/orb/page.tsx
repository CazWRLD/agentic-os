import type { Metadata } from "next";
import { OrbView } from "@/components/orb/orb-view";
import { getOrCreateToken } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { profileInfo } from "@/lib/hermes-profile";

export const dynamic = "force-dynamic";

/**
 * The floating orb: what Agentic OS shrinks into. Opened by the desktop app's orb
 * controller (scripts/orb.py) in its own borderless, always-on-top window; the layout
 * renders it without the side panel or top bar (components/chrome-gate.tsx).
 * The window title carries the controller's nonce so it can find this window.
 */
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ n?: string }> }): Promise<Metadata> {
  const { n } = await searchParams;
  return { title: `orb ${n ?? ""}`.trim() };
}

export default async function OrbPage({ searchParams }: { searchParams: Promise<{ n?: string }> }) {
  const { n } = await searchParams;
  let model: string | null = null;
  try { model = profileInfo().model; } catch { /* no profile yet */ }
  return <OrbView token={getOrCreateToken()} agent={getConfig().agent_name || "Celeste"} model={model} nonce={n ?? ""} />;
}
