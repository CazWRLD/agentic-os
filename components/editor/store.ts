"use client";
/**
 * Client state for the editor: the project + undo history (through lib/editor/commands), the
 * selection, playhead, tool, panel focus and view. A tiny external store so the 30 fps playhead
 * only re-renders the components that read it.
 */
import { useSyncExternalStore } from "react";
import type { Frames, Project } from "@/lib/editor/model";
import { activeSequence } from "@/lib/editor/model";
import { type Command, type History, EditError, apply, emptyHistory, exec, redo, undo } from "@/lib/editor/commands";

export type ToolId = "select" | "track" | "ripple" | "roll" | "razor" | "slip" | "slide" | "hand" | "zoom";
export type PanelId = "source" | "controls" | "program" | "bin" | "effects" | "timeline" | "meters";
export type Workspace = "edit" | "color" | "audio";
export type JobView = {
  id: string; kind: string; label: string; status: string; progress: number; error?: string; output?: string; hash?: string; range?: [number, number]; mediaId?: string;
};

export type EdState = {
  project: Project;
  history: History;
  dirty: boolean;
  savedAt: number;
  selection: string[];
  playhead: Frames;
  /** shuttle rate of the program monitor: 0 = paused */
  rate: number;
  tool: ToolId;
  focus: PanelId;
  sourceId: string | null;
  sourceFrame: Frames;
  sourceRate: number;
  /** live preview of an in-progress drag (not in history yet) */
  drag: Project | null;
  snapAt: Frames | null;
  message: { text: string; kind: "info" | "error"; at: number } | null;
  pxPerFrame: number;
  scroll: Frames;
  videoH: number;
  audioH: number;
  workspace: Workspace;
  topLeftTab: "source" | "controls";
  controlsTab: "clip" | "color" | "audio";
  bottomLeftTab: "project" | "effects";
  maximized: PanelId | null;
  jobs: JobView[];
  exportOpen: boolean;
  helpOpen: boolean;
  projectsOpen: boolean;
  timecodeFrames: boolean;
  resolution: 1 | 2 | 4;
  dropped: boolean;
  clipboard: { trackIndex: number; kind: "video" | "audio"; offset: Frames; item: unknown }[] | null;
  binQuery: string;
};

type Listener = () => void;

export class EditorStore {
  state: EdState;
  private ls = new Set<Listener>();
  constructor(project: Project) {
    this.state = {
      project, history: emptyHistory(), dirty: false, savedAt: Date.now(), selection: [], playhead: activeSequence(project).playhead ?? 0, rate: 0,
      tool: "select", focus: "timeline", sourceId: null, sourceFrame: 0, sourceRate: 0, drag: null, snapAt: null, message: null,
      pxPerFrame: 4, scroll: 0, videoH: 46, audioH: 46, workspace: "edit", topLeftTab: "source", controlsTab: "clip", bottomLeftTab: "project",
      maximized: null, jobs: [], exportOpen: false, helpOpen: false, projectsOpen: false, timecodeFrames: false, resolution: 2, dropped: false,
      clipboard: null, binQuery: "",
    };
  }
  subscribe = (l: Listener) => { this.ls.add(l); return () => { this.ls.delete(l); }; };
  get = () => this.state;
  set(patch: Partial<EdState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.ls) l();
  }
  /** Run an edit as one undo step. Returns the command's result, or undefined when it was refused. */
  run<R>(cmd: Command<R>): R | undefined {
    try {
      const r = exec({ project: this.state.project, history: this.state.history }, cmd);
      this.set({ project: r.project, history: r.history, dirty: true, drag: null, snapAt: null });
      return r.result;
    } catch (e) {
      this.say(e instanceof EditError ? e.message : `Couldn't ${cmd.label}: ${(e as Error).message}`, "error");
      this.set({ drag: null, snapAt: null });
      return undefined;
    }
  }
  /** Apply without an undo step (proxy status, playhead persistence). */
  quiet<R>(cmd: Command<R>): R | undefined {
    try {
      const r = apply(this.state.project, cmd);
      this.set({ project: r.project, dirty: true });
      return r.result;
    } catch { return undefined; }
  }
  /** Try a command on the current project for a live drag preview. */
  preview<R>(cmd: Command<R>): { project: Project; result: R } | null {
    try { const r = apply(this.state.project, cmd); this.set({ drag: r.project }); return r; } catch { return null; }
  }
  undo() {
    const r = undo({ project: this.state.project, history: this.state.history });
    if (!r) return this.say("Nothing to undo.");
    this.set({ project: r.project, history: r.history, dirty: true, selection: this.validSel(r.project) });
    this.say(`Undid ${r.label}`);
  }
  redo() {
    const r = redo({ project: this.state.project, history: this.state.history });
    if (!r) return this.say("Nothing to redo.");
    this.set({ project: r.project, history: r.history, dirty: true, selection: this.validSel(r.project) });
    this.say(`Redid ${r.label}`);
  }
  private validSel(p: Project) {
    const ids = new Set(activeSequence(p).tracks.flatMap((t) => t.items.map((i) => i.id)));
    return this.state.selection.filter((id) => ids.has(id));
  }
  say(text: string, kind: "info" | "error" = "info") { this.set({ message: { text, kind, at: Date.now() } }); }
}

export function useEd<T>(store: EditorStore, sel: (s: EdState) => T): T {
  return useSyncExternalStore(store.subscribe, () => sel(store.state), () => sel(store.state));
}

/** The project the UI should draw: the live drag preview when one is in progress. */
export const shown = (s: EdState) => s.drag ?? s.project;
