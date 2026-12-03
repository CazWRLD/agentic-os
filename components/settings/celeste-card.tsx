"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CircleDot, Download, Loader2, RotateCw, Search, Sparkles, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import type { CelesteJob, UpdateCheck } from "@/lib/celeste-ops";

/**
 * Settings card: check for, install, and restart the agent's engine (Hermes),
 * with live steps, a safety copy and automatic rollback. The tray app does the
 * work; this card asks and shows progress.
 */

type Status = { running: boolean; tray: boolean; job: CelesteJob | null; update: UpdateCheck | null };

const ACTION_LABEL = { check: "Checking for an update", restart: "Restarting", update: "Updating" } as const;

export function CelesteCard({ token, agent }: { token: string; agent: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [pending, setPending] = useState<string | null>(null); // request id not yet picked up
  const [error, setError] = useState<string | null>(null);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    let busy = false;
    try {
      const r = await fetch("/api/system/celeste", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
      if (r.ok) {
        const s = (await r.json()) as Status;
        setStatus(s);
        busy = s.job?.state === "running";
        setPending((p) => (p && s.job?.id === p ? null : p));
      }
    } catch {
      /* the Console itself may be restarting; try again */
      busy = true;
    }
    timer.current = setTimeout(load, busy || pending ? 1500 : 15000);
  }, [token, pending]);

  useEffect(() => {
    void load();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [load]);

  const ask = async (action: "check" | "restart" | "update") => {
    setError(null);
    setConfirmUpdate(false);
    try {
      const r = await fetch("/api/system/celeste", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ action }),
      });
      const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!r.ok || !d.id) throw new Error(d.error ?? `request failed (${r.status})`);
      setPending(d.id);
      setPendingAction(action);
      window.dispatchEvent(new Event("aos:health"));
      setTimeout(load, 800);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const job = status?.job ?? null;
  const running = !!pending || job?.state === "running";
  const showJob = job && (running || (job.ended && Date.now() / 1000 - job.ended < 3600));

  return (
    <Card className="md:col-span-2">
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="text-sm font-medium">{agent} (Hermes)</CardTitle>
        <span className="flex items-center gap-1.5 text-xs">
          <span className={cn("h-2 w-2 rounded-full",
            running ? "bg-amber-400 animate-pulse" : status?.running ? "bg-emerald-400" : "bg-red-500")} />
          {running ? "busy" : status == null ? "checking…" : status.running ? "running" : "not running"}
        </span>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          Updates run like a game launcher&apos;s: Agentic OS closes, a small updater window saves a safety copy of
          settings, chats and memories, installs the new version with a progress bar, then reopens Agentic OS and
          checks {agent} answers. If anything fails, the previous version comes back on its own.
        </p>

        {status?.update?.available && !running && (
          <div className="flex items-center gap-2 rounded-md border border-[hsl(var(--accent-base)/0.4)] bg-[hsl(var(--accent-base)/0.12)] px-3 py-2 text-xs">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
            <span className="flex-1">
              <span className="font-medium text-[hsl(var(--fg-primary))]">Update available.</span>{" "}
              {status.update.latest ? `${status.update.latest} is ready` : "A newer version is ready"}
              {status.update.current ? ` (you have ${status.update.current})` : ""}
              {status.update.behind ? `, ${status.update.behind.toLocaleString()} changes` : ""}.
            </span>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Btn onClick={() => ask("check")} disabled={running} icon={Search}>Check for update</Btn>
          {confirmUpdate ? (
            <span className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs">
              Agentic OS closes for a few minutes, then reopens.
              <Btn onClick={() => ask("update")} icon={Download} primary>Update now</Btn>
              <button type="button" onClick={() => setConfirmUpdate(false)} className="opacity-70 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
            </span>
          ) : (
            <Btn onClick={() => setConfirmUpdate(true)} disabled={running} icon={Download} primary>Update {agent}</Btn>
          )}
          <Btn onClick={() => ask("restart")} disabled={running} icon={RotateCw}>Restart {agent}</Btn>
        </div>

        {status && !status.tray && (
          <p className="flex items-start gap-1.5 text-xs text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            The Agentic OS app isn&apos;t running, so these buttons can&apos;t work. Open Agentic OS from the Start menu.
          </p>
        )}
        {error && <p className="text-xs text-red-400">{error}</p>}

        {pending && job?.id !== pending && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />
            {pendingAction === "update" ? "Opening the updater. Agentic OS closes in a moment and reopens when the update is done." : "Starting…"}
          </p>
        )}

        {showJob && job && job.id !== pending && (
          <div className="rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] p-3">
            <div className="mb-2 text-xs font-medium">
              {job.state === "running" ? `${ACTION_LABEL[job.action]} ${agent}…` : `${ACTION_LABEL[job.action]} ${agent}`}
              {job.from_version && <span className="ml-2 font-mono text-[10px] text-muted-foreground">from {job.from_version}</span>}
            </div>
            <ol className="space-y-1">
              {job.steps.map((s, i) => (
                <li key={i} className="flex items-center gap-2 text-xs">
                  {s.state === "done" ? <Check className="h-3.5 w-3.5 text-emerald-400" />
                    : s.state === "failed" ? <X className="h-3.5 w-3.5 text-red-400" />
                    : <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />}
                  <span className={s.state === "running" ? "text-[hsl(var(--fg-primary))]" : "text-muted-foreground"}>{s.name}</span>
                </li>
              ))}
            </ol>
            {job.state === "running" && job.detail && (
              <p className="mt-2 truncate font-mono text-[10px] text-muted-foreground" title={job.detail}>
                <CircleDot className="mr-1 inline h-3 w-3" />{job.detail}
              </p>
            )}
            {job.state !== "running" && (
              <div className={cn("mt-2 text-xs",
                job.state === "done" ? "text-emerald-300" : job.state === "rolled_back" ? "text-amber-200" : "text-red-300")}>
                <p className="font-medium">{job.message}</p>
                {job.fix && <p className="mt-0.5 opacity-90">{job.fix}</p>}
              </div>
            )}
            {job.state === "done" && !!job.whats_new?.length && (
              <div className="mt-2 text-xs text-muted-foreground">
                <p className="mb-1 font-medium text-[hsl(var(--fg-primary))]">What&apos;s new</p>
                <ul className="space-y-0.5">{job.whats_new.map((n, i) => <li key={i}>• {n}</li>)}</ul>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Btn({ children, onClick, disabled, icon: Icon, primary }: {
  children: React.ReactNode; onClick: () => void; disabled?: boolean;
  icon: React.ComponentType<{ className?: string }>; primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        primary
          ? "border-transparent bg-gradient-to-br from-[hsl(var(--accent-base))] to-[hsl(var(--accent-glow))] text-white shadow-sm hover:opacity-90"
          : "border-[hsl(var(--border-default))] hover:bg-[hsl(var(--bg-elevated))]",
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {children}
    </button>
  );
}
