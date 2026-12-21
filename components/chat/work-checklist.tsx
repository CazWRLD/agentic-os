"use client";
import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronRight, Circle, CircleSlash, Globe, Loader2, X } from "lucide-react";
import type { ChatStep, ChatTurn } from "@/lib/chats";
import { checklistFrom, stepFailed, stepsSummary, stepTitle, type CheckRow } from "@/lib/chat-steps";
import { turnMetaToken } from "./turn-meta";

type AssistantTurn = Extract<ChatTurn, { role: "assistant" }>;
type Ctx = { turn: AssistantTurn; steps: ChatStep[]; onLink: (u: string) => void };

const URL_RE = /https?:\/\/[^\s"'<>)\]}]+/;
/** Without a plan, only this many of the latest steps show until you ask for the rest. */
const SHOWN = 6;

/**
 * The assistant's work on one reply, as a checklist: a filled tick for what's done, a spinner for
 * what's running, an empty circle for what's to come. Commands, code and results stay behind
 * each line's "Show details".
 */
export function WorkChecklist({ turn, live, onLink }: { turn: AssistantTurn; live: boolean; onLink: (u: string) => void }) {
  const [folded, setFolded] = useState(false);
  const [all, setAll] = useState(false);
  const saved = turn.parts.flatMap((p) => (p.kind === "step" ? [p.step] : []));
  // A reply that ended has nothing running any more, whatever was saved.
  const steps = live ? saved : saved.map((s) => (s.status === "running" ? { ...s, status: "done" as const } : s));
  const list = checklistFrom(steps, live);
  if (!list) return null;
  const { rows, planned } = list;
  const counted = rows.filter((r) => r.state !== "cancelled");
  const done = counted.filter((r) => r.state === "done" || r.state === "failed").length;
  const finished = !live && done === counted.length;
  const hidden = planned || all ? 0 : Math.max(0, rows.length - SHOWN);
  const title = live ? "Working on it" : turn.status === "stopped" ? "Stopped" : turn.status === "error" ? "Didn't finish" : finished ? "All done" : "Finished";
  const ctx: Ctx = { turn, steps, onLink };
  return (
    <section data-slot="work-checklist" aria-label="Work checklist"
      className="work-checklist rounded-2xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-4 py-3">
      <button type="button" onClick={() => setFolded((f) => !f)} aria-expanded={!folded} title={folded ? "Show the checklist" : "Fold the checklist"}
        className="dense flex w-full items-center gap-2 text-left">
        <span className="text-[13px] font-semibold text-[hsl(var(--fg-primary))]">{title}</span>
        <span className="ml-auto text-[11px] tabular-nums text-[hsl(var(--fg-dim))]">{planned ? `${done} of ${counted.length}` : stepsSummary(rows.flatMap((r) => r.steps))}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[hsl(var(--fg-dim))] transition-transform ${folded ? "-rotate-90" : ""}`} />
      </button>
      {!folded && (
        <ol className="dense mt-2 space-y-0.5">
          {hidden > 0 && (
            <li>
              <button type="button" onClick={() => setAll(true)} className="dense py-1 pl-[30px] text-xs text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
                Show {hidden} earlier {hidden === 1 ? "step" : "steps"}
              </button>
            </li>
          )}
          {rows.slice(hidden).map((r) => <Line key={r.key} row={r} ctx={ctx} />)}
        </ol>
      )}
    </section>
  );
}

function Mark({ state }: { state: CheckRow["state"] }) {
  const box = "h-[18px] w-[18px] shrink-0";
  if (state === "running") return <Loader2 aria-label="In progress" className={`${box} animate-spin text-[hsl(var(--accent-base))]`} />;
  if (state === "cancelled") return <CircleSlash aria-label="Skipped" className={`${box} text-[hsl(var(--fg-dim))]`} />;
  if (state === "pending") return <Circle aria-label="Not started" className={`${box} text-[hsl(var(--fg-dim))]`} strokeWidth={1.75} />;
  const bad = state === "failed";
  return (
    <span role="img" aria-label={bad ? "Failed" : "Done"}
      className={`${box} flex items-center justify-center rounded-full text-white ${bad ? "bg-[hsl(var(--status-err))]" : "bg-[hsl(var(--accent-base))]"}`}>
      {bad ? <X className="h-3 w-3" strokeWidth={3} /> : <Check className="h-3 w-3" strokeWidth={3} />}
    </span>
  );
}

function Line({ row, ctx, small }: { row: CheckRow; ctx: Ctx; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const can = row.steps.length > 0;
  const struck = row.state === "done" || row.state === "cancelled";
  const url = small && row.steps.length === 1 ? URL_RE.exec(row.steps[0].input ?? "")?.[0] : undefined;
  return (
    <li>
      <div className="group flex items-start gap-3 py-1">
        <Mark state={row.state} />
        <span className={`min-w-0 flex-1 break-words leading-[18px] ${small ? "text-xs" : "text-[13px]"} ${struck ? "text-[hsl(var(--fg-dim))] line-through decoration-[hsl(var(--fg-dim)/0.6)]"
          : row.state === "running" ? "font-medium text-[hsl(var(--fg-primary))]" : "text-[hsl(var(--fg-secondary))]"}`}>
          {row.label}
        </span>
        {url && (
          <button type="button" onClick={() => ctx.onLink(url)} title={`Open ${url} in the browser panel`} aria-label="Open in browser panel"
            className="shrink-0 text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--accent-base))]"><Globe className="h-3.5 w-3.5" /></button>
        )}
        {can && (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} details: ${row.label}`}
            className="dense flex shrink-0 items-center gap-1 text-[11px] leading-[18px] text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-primary))]">
            <span className={open ? "" : "opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"}>{open ? "Hide details" : "Show details"}</span>
            <ChevronRight className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`} />
          </button>
        )}
      </div>
      {open && (
        <div className="mb-1.5 ml-[30px]">
          {row.steps.length === 1 ? <Details step={row.steps[0]} ctx={ctx} /> : (
            <ol>
              {row.steps.map((s, i) => (
                <Line key={i} small ctx={ctx} row={{ key: String(i), label: stepTitle(s), steps: [s], state: s.status === "running" ? "running" : stepFailed(s) ? "failed" : "done" }} />
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

/** The raw side of one tool call: read in full from Hermes' log when opened, else the short preview. */
function Details({ step, ctx }: { step: ChatStep; ctx: Ctx }) {
  const [full, setFull] = useState<{ input?: string; output?: string } | null>(null);
  const running = step.status === "running";
  const same = ctx.steps.filter((s) => s.tool === step.tool);
  const nth = same.indexOf(step);
  const { runId } = ctx.turn;
  const of = same.length;
  useEffect(() => {
    if (running || !runId || nth < 0) return;
    let on = true;
    fetch("/api/chat/step", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${turnMetaToken()}` },
      body: JSON.stringify({ run_id: runId, tool: step.tool, nth, of, call_id: step.callId }),
    }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (on && d) setFull(d); }).catch(() => { /* the preview stays */ });
    return () => { on = false; };
  }, [running, runId, nth, of, step.tool, step.callId]);
  const secs = step.ended ? ` · ${((step.ended - step.started) / 1000).toFixed(1)}s` : "";
  return (
    <div className="space-y-2 rounded-lg bg-[hsl(var(--border-default))]/25 p-2.5 text-xs">
      <p className="font-mono text-[10px] text-[hsl(var(--fg-dim))]">{step.tool}{secs}</p>
      <Io label="Input" text={full?.input ?? step.input} />
      <Io label="Result" text={running ? undefined : full?.output ?? step.output} placeholder={running ? "Still running…" : "No result saved."} />
    </div>
  );
}

function Io({ label, text, placeholder = "None." }: { label: string; text?: string; placeholder?: string }) {
  return (
    <div>
      <p className="mb-0.5 text-[10px] text-[hsl(var(--fg-dim))]">{label}</p>
      {text ? <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed">{text}</pre>
        : <p className="text-[hsl(var(--fg-dim))]">{placeholder}</p>}
    </div>
  );
}
