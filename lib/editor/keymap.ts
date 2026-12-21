/**
 * Editor key bindings. The handler and the "?" overlay are both generated from this table, so
 * the docs can't drift from the code. Keys follow the common NLE layout (see SHORTCUTS.md);
 * browser-reserved combos are remapped (Clear In = Alt+I, Link = Alt+L) and Ctrl+W/T/N are never bound.
 *
 * Key syntax: modifiers in the order Ctrl+Alt+Shift, then the key as `KeyboardEvent.key`
 * (lower-case letters), e.g. "Ctrl+Shift+K", "Alt+ArrowLeft", "Shift+Delete", "`".
 */
export type Scope = "global" | "timeline" | "source" | "program" | "bin";
export type Binding = { keys: string[]; action: string; label: string; group: string; scope?: Scope };

export const BINDINGS: Binding[] = [
  // transport
  { keys: [" "], action: "play", label: "Play / stop", group: "Transport" },
  { keys: ["l"], action: "shuttle+", label: "Shuttle forward (repeat = faster)", group: "Transport" },
  { keys: ["j"], action: "shuttle-", label: "Shuttle reverse (repeat = faster)", group: "Transport" },
  { keys: ["k"], action: "stop", label: "Stop (hold K + tap J/L = step a frame)", group: "Transport" },
  { keys: ["Shift+l"], action: "shuttle+fine", label: "Shuttle a little faster forward", group: "Transport" },
  { keys: ["Shift+j"], action: "shuttle-fine", label: "Shuttle a little faster reverse", group: "Transport" },
  { keys: ["ArrowRight"], action: "step+1", label: "Step 1 frame forward", group: "Transport" },
  { keys: ["ArrowLeft"], action: "step-1", label: "Step 1 frame back", group: "Transport" },
  { keys: ["Shift+ArrowRight"], action: "step+5", label: "Step 5 frames forward", group: "Transport" },
  { keys: ["Shift+ArrowLeft"], action: "step-5", label: "Step 5 frames back", group: "Transport" },
  { keys: ["ArrowDown"], action: "nextEdit", label: "Next edit (targeted tracks)", group: "Transport" },
  { keys: ["ArrowUp"], action: "prevEdit", label: "Previous edit (targeted tracks)", group: "Transport" },
  { keys: ["Shift+ArrowDown"], action: "nextEditAny", label: "Next edit (any track)", group: "Transport" },
  { keys: ["Shift+ArrowUp"], action: "prevEditAny", label: "Previous edit (any track)", group: "Transport" },
  { keys: ["Home"], action: "home", label: "Go to start", group: "Transport" },
  { keys: ["End"], action: "end", label: "Go to end", group: "Transport" },
  { keys: ["Ctrl+Shift+ "], action: "playInOut", label: "Play In to Out", group: "Transport" },
  // marking
  { keys: ["i"], action: "markIn", label: "Mark In", group: "Marking" },
  { keys: ["o"], action: "markOut", label: "Mark Out", group: "Marking" },
  { keys: ["x"], action: "markClip", label: "Mark clip", group: "Marking" },
  { keys: ["/"], action: "markSelection", label: "Mark selection", group: "Marking" },
  { keys: ["Shift+i"], action: "goIn", label: "Go to In", group: "Marking" },
  { keys: ["Shift+o"], action: "goOut", label: "Go to Out", group: "Marking" },
  { keys: ["Alt+i"], action: "clearIn", label: "Clear In", group: "Marking" },
  { keys: ["Ctrl+Shift+o"], action: "clearOut", label: "Clear Out", group: "Marking" },
  { keys: ["Ctrl+Shift+x"], action: "clearInOut", label: "Clear In and Out", group: "Marking" },
  { keys: ["m"], action: "marker", label: "Add marker", group: "Marking" },
  { keys: ["Shift+m"], action: "nextMarker", label: "Next marker", group: "Marking" },
  { keys: ["Ctrl+Shift+m"], action: "prevMarker", label: "Previous marker", group: "Marking" },
  { keys: ["Ctrl+Alt+m"], action: "clearMarker", label: "Clear marker at playhead", group: "Marking" },
  // editing
  { keys: [","], action: "insert", label: "Insert (from Source)", group: "Editing" },
  { keys: ["."], action: "overwrite", label: "Overwrite (from Source)", group: "Editing" },
  { keys: [";"], action: "lift", label: "Lift In to Out", group: "Editing" },
  { keys: ["'"], action: "extract", label: "Extract In to Out", group: "Editing" },
  { keys: ["Ctrl+k"], action: "addEdit", label: "Add edit (targeted tracks)", group: "Editing" },
  { keys: ["Ctrl+Shift+k"], action: "addEditAll", label: "Add edit to all tracks", group: "Editing" },
  { keys: ["q"], action: "rippleTrimPrev", label: "Ripple trim previous edit to playhead", group: "Editing" },
  { keys: ["w"], action: "rippleTrimNext", label: "Ripple trim next edit to playhead", group: "Editing" },
  { keys: ["e"], action: "extendEdit", label: "Extend selected edit to playhead", group: "Editing" },
  { keys: ["Shift+Delete", "Alt+Backspace"], action: "rippleDelete", label: "Ripple delete", group: "Editing" },
  { keys: ["Delete", "Backspace"], action: "clear", label: "Clear (leave gap)", group: "Editing" },
  { keys: ["Alt+ArrowLeft"], action: "nudge-1", label: "Nudge clip 1 frame left", group: "Editing" },
  { keys: ["Alt+ArrowRight"], action: "nudge+1", label: "Nudge clip 1 frame right", group: "Editing" },
  { keys: ["Alt+Shift+ArrowLeft"], action: "nudge-5", label: "Nudge clip 5 frames left", group: "Editing" },
  { keys: ["Alt+Shift+ArrowRight"], action: "nudge+5", label: "Nudge clip 5 frames right", group: "Editing" },
  { keys: ["d"], action: "selectAtPlayhead", label: "Select clip at playhead", group: "Editing" },
  { keys: ["f"], action: "matchFrame", label: "Match frame (open in Source)", group: "Editing" },
  { keys: ["g"], action: "gain", label: "Audio gain…", group: "Editing" },
  { keys: ["Shift+e"], action: "enable", label: "Enable / disable clip", group: "Editing" },
  { keys: ["Alt+l"], action: "link", label: "Link / unlink", group: "Editing" },
  { keys: ["Ctrl+d"], action: "videoTransition", label: "Apply cross dissolve at nearest edit", group: "Editing" },
  { keys: ["Ctrl+Shift+d"], action: "audioTransition", label: "Apply audio crossfade at nearest edit", group: "Editing" },
  { keys: ["Shift+d"], action: "transitionsSelection", label: "Apply default transitions to selection", group: "Editing" },
  { keys: ["Enter"], action: "renderPreview", label: "Render preview In to Out", group: "Editing" },
  { keys: ["s"], action: "snap", label: "Snapping on / off", group: "Editing" },
  // tools
  { keys: ["v"], action: "tool:select", label: "Selection tool", group: "Tools" },
  { keys: ["a"], action: "tool:track", label: "Track select forward tool", group: "Tools" },
  { keys: ["b"], action: "tool:ripple", label: "Ripple edit tool", group: "Tools" },
  { keys: ["n"], action: "tool:roll", label: "Rolling edit tool", group: "Tools" },
  { keys: ["c"], action: "tool:razor", label: "Razor tool", group: "Tools" },
  { keys: ["y"], action: "tool:slip", label: "Slip tool", group: "Tools" },
  { keys: ["u"], action: "tool:slide", label: "Slide tool", group: "Tools" },
  { keys: ["h"], action: "tool:hand", label: "Hand tool", group: "Tools" },
  { keys: ["z"], action: "tool:zoom", label: "Zoom tool", group: "Tools" },
  // view
  { keys: ["="], action: "zoomIn", label: "Zoom in", group: "View" },
  { keys: ["-"], action: "zoomOut", label: "Zoom out", group: "View" },
  { keys: ["\\"], action: "zoomFit", label: "Zoom to sequence", group: "View" },
  { keys: ["Ctrl+="], action: "videoTaller", label: "Taller video tracks", group: "View" },
  { keys: ["Ctrl+-"], action: "videoShorter", label: "Shorter video tracks", group: "View" },
  { keys: ["Alt+="], action: "audioTaller", label: "Taller audio tracks", group: "View" },
  { keys: ["Alt+-"], action: "audioShorter", label: "Shorter audio tracks", group: "View" },
  { keys: ["PageDown"], action: "pageRight", label: "Scroll one screen right", group: "View" },
  { keys: ["PageUp"], action: "pageLeft", label: "Scroll one screen left", group: "View" },
  // panels
  { keys: ["Shift+!"], action: "focus:bin", label: "Project panel", group: "Panels" },
  { keys: ["Shift+@"], action: "focus:source", label: "Source monitor", group: "Panels" },
  { keys: ["Shift+#"], action: "focus:timeline", label: "Timeline", group: "Panels" },
  { keys: ["Shift+$"], action: "focus:program", label: "Program monitor", group: "Panels" },
  { keys: ["Shift+%"], action: "focus:controls", label: "Effect Controls", group: "Panels" },
  { keys: ["Shift+&"], action: "focus:effects", label: "Effects", group: "Panels" },
  { keys: ["`"], action: "maximize", label: "Maximize panel under pointer", group: "Panels" },
  { keys: ["Shift+~"], action: "maximizeFocused", label: "Maximize focused panel", group: "Panels" },
  { keys: ["Alt+Shift+!"], action: "ws:edit", label: "Editing workspace", group: "Panels" },
  { keys: ["Alt+Shift+@"], action: "ws:color", label: "Color workspace", group: "Panels" },
  { keys: ["Alt+Shift+#"], action: "ws:audio", label: "Audio workspace", group: "Panels" },
  { keys: ["Alt+Shift+)"], action: "ws:reset", label: "Reset layout", group: "Panels" },
  // file / edit
  { keys: ["Ctrl+s"], action: "save", label: "Save", group: "File" },
  { keys: ["Ctrl+o"], action: "open", label: "Open project", group: "File" },
  { keys: ["Ctrl+Alt+n"], action: "newProject", label: "New project", group: "File" },
  { keys: ["Ctrl+i"], action: "import", label: "Import", group: "File" },
  { keys: ["Ctrl+m"], action: "export", label: "Export", group: "File" },
  { keys: ["Alt+Shift+m"], action: "queueExport", label: "Queue export with last settings", group: "File" },
  { keys: ["Ctrl+z"], action: "undo", label: "Undo", group: "File" },
  { keys: ["Ctrl+Shift+z", "Ctrl+y"], action: "redo", label: "Redo", group: "File" },
  { keys: ["Ctrl+x"], action: "cut", label: "Cut", group: "File" },
  { keys: ["Ctrl+c"], action: "copy", label: "Copy", group: "File" },
  { keys: ["Ctrl+v"], action: "paste", label: "Paste (at playhead, same tracks)", group: "File" },
  { keys: ["Ctrl+Shift+v"], action: "pasteInsert", label: "Paste insert", group: "File" },
  { keys: ["Ctrl+a"], action: "selectAll", label: "Select all", group: "File" },
  { keys: ["Ctrl+Shift+a"], action: "deselect", label: "Deselect all", group: "File" },
  { keys: ["Ctrl+f"], action: "find", label: "Find in Project bin", group: "File" },
  { keys: ["Shift+?"], action: "help", label: "Show shortcuts", group: "File" },
  { keys: ["Escape"], action: "escape", label: "Close dialog / restore panel", group: "File" },
];

/** Normalise a keyboard event to the table's key syntax. */
export function eventKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): string {
  let k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === "Spacebar") k = " ";
  if (k === "+" && !e.shiftKey) k = "=";
  const mods = [(e.ctrlKey || e.metaKey) && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean);
  // shifted digits/symbols already arrive as the shifted character ("!" for Shift+1); keep Shift in front
  return [...mods, k].join("+");
}

const INDEX = new Map<string, Binding>();
for (const b of BINDINGS) for (const k of b.keys) INDEX.set(k, b);

export function lookup(e: Parameters<typeof eventKey>[0]): Binding | undefined {
  return INDEX.get(eventKey(e));
}

/** Pretty label for the overlay ("Ctrl+Shift+K", "Space"). */
export const prettyKey = (k: string) =>
  k.replace(/(^|\+) $/, "$1Space").replace(/\+([a-z])$/, (_, c: string) => `+${c.toUpperCase()}`).replace(/^([a-z])$/, (c) => c.toUpperCase())
    .replace("Shift+!", "Shift+1").replace("Shift+@", "Shift+2").replace("Shift+#", "Shift+3").replace("Shift+$", "Shift+4")
    .replace("Shift+%", "Shift+5").replace("Shift+&", "Shift+7").replace("Shift+)", "Shift+0").replace("Shift+~", "Shift+`").replace("Shift+?", "?")
    .replace("Arrow", "");
