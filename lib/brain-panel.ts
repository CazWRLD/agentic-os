"use client";
import { useSyncExternalStore } from "react";
import type { BrainNode, BrainType } from "./brain";

/**
 * The Brain view hands its panel state to the one side panel (components/nav.tsx),
 * so Brain's search, Find and Focus live in the same panel as the page list
 * instead of a second panel floating over the graph.
 */
export type BrainPanelState = {
  agent: string;
  nodes: BrainNode[];
  linkCount: number;
  hubs: { id: string; title: string; type: BrainType; degree: number }[];
  sel: BrainNode | undefined;
  linked: BrainNode[];
  colorOf: Map<BrainType, string>;
  accent: string;
  select: (id: string | null) => void;
  /** Nodes focused before this one, most recent last (for Back and Recent). */
  trail: BrainNode[];
  back: () => void;
  colorMode: "type" | "heat";
  setColorMode: (m: "type" | "heat") => void;
};

let state: BrainPanelState | null = null;
const subs = new Set<() => void>();

export function setBrainPanel(next: BrainPanelState | null) {
  state = next;
  subs.forEach((f) => f());
}

export function useBrainPanel(): BrainPanelState | null {
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f); }; },
    () => state,
    () => null,
  );
}
