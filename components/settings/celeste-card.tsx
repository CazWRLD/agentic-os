"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CircleDot, Download, Hourglass, Loader2, Moon, RotateCw, Search, Sparkles, Undo2, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import type { CelesteJob, UpdateCheck, UpdaterSettings } from "@/lib/celeste-ops";

/**
 * Settings card: check for, install, roll back and restart the agent's engine (Hermes).
 * The new version is built in a folder of its own while the agent keeps working, then
 * switched in; the previous one stays for an instant Go back. The tray app and the
 * updater window do the work; this card asks and shows progress.
 */

type Status = {
  running: boolean; tray: boolean; job: CelesteJob | null; update: UpdateCheck | null;
  settings?: UpdaterSettings; versions?: { current: string | null; previous: string | null };
};

const ACTION_LABEL = { check: "Checking for an update", restart: "Restarting", update: "Updating", rollback: "Going back" } as const;
const WAIT_CHOICES = [0, 1, 3, 7];

function day(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function CelesteCard({ token, agent }: { token: string; agent: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [pending, setPending] = useState<string | null>(null); // request id not yet picked up
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"update" | "rollback" | null>(null);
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

  const post = async (body: object) => {
    const r = await fetch("/api/system/celeste", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string; settings?: UpdaterSettings };
    if (!r.ok) throw new Error(d.error ?? `request failed (${r.status})`);
    return d;
  };

  const ask = async (action: "check" | "restart" | "update" | "rollback") => {
    setError(null);
    setConfirm(null);
    try {
      const d = await post({ action });
      if (!d.id) throw new Error("no request id");
      setPending(d.id);
      setPendingAction(action);
      window.dispatchEvent(new Event("aos:health"));
      setTimeout(load, 800);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const setSetting = async (patch: Partial<UpdaterSettings>) => {
    setError(null);
    setStatus((s) => (s && s.settings ? { ...s, settings: { ...s.settings, ...patch } } : s));
    try {
      const d = await post({ settings: patch });
      if (d.settings) setStatus((s) => (s ? { ...s, settings: d.settings } : s));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const job = status?.job ?? null;
  const running = !!pending || job?.state === "running";
  const showJob = job && (running || (job.ended && Date.now() / 1000 - job.ended < 3600));
  const upd = status?.update;
  const waiting = !!upd?.available && !!upd.wait_until && upd.wait_until > Date.now() / 1000;
  const settings = status?.settings;
  const previous = status?.versions?.previous;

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
          Updates build the new version in a folder of its own while {agent} keeps working, test it there, then
          switch her over in under a minute and check she answers. The version she ran before stays on disk, so
          Go back switches to it in seconds. Your own changes to Hermes come along to each new version.
        </p>

        {upd?.available && !running && (
          <div className="flex items-center gap-2 rounded-md border border-[hsl(var(--accent-base)/0.4)] bg-[hsl(var(--accent-base)/0.12)] px-3 py-2 text-xs">
            {waiting ? <Hourglass className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
              : <Sparkles className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />}
            <span className="flex-1">
              <span className="font-medium text-[hsl(var(--fg-primary))]">{waiting ? "New release." : "Update ready."}</span>{" "}
              {upd.latest ? `${upd.latest} is out` : "A newer version is out"}
              {upd.current ? ` (you have ${upd.current})` : ""}.
              {waiting && upd.wait_until
                ? ` Waiting until ${day(upd.wait_until)} so early problems get found first. Update installs it now anyway.`
                : ""}
            </span>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Btn onClick={() => ask("check")} disabled={running} icon={Search}>Check for update</Btn>
          {confirm === "update" ? (
            <span className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs">
              {agent} keeps working while it builds; she pauses under a minute at the end.
              <Btn onClick={() => ask("update")} icon={Download} primary>Update now</Btn>
              <button type="button" onClick={() => setConfirm(null)} className="opacity-70 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
            </span>
          ) : (
            <Btn onClick={() => setConfirm("update")} disabled={running} icon={Download} primary>Update {agent}</Btn>
          )}
          {previous && (confirm === "rollback" ? (
            <span className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs">
              Switch back to the version from {previous.slice(0, 8).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")}?
              <Btn onClick={() => ask("rollback")} icon={Undo2}>Go back</Btn>
              <button type="button" onClick={() => setConfirm(null)} className="opacity-70 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
            </span>
          ) : (
            <Btn onClick={() => setConfirm("rollback")} disabled={running} icon={Undo2}>Go back</Btn>
          ))}
          <Btn onClick={() => ask("restart")} disabled={running} icon={RotateCw}>Restart {agent}</Btn>
        </div>

        {settings && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
            <label className="flex items-center gap-1.5">
              <Hourglass className="h-3.5 w-3.5" />
              Wait on brand-new releases
              <select
                value={settings.wait_days}
                onChange={(e) => void setSetting({ wait_days: Number(e.target.value) })}
                className="rounded border border-[hsl(var(--border-default))] bg-transparent px-1 py-0.5 text-xs text-[hsl(var(--fg-primary))]"
              >
                {WAIT_CHOICES.map((d) => <option key={d} value={d}>{d === 0 ? "no wait" : `${d} day${d > 1 ? "s" : ""}`}</option>)}
              </select>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={settings.overnight}
                onChange={(e) => void setSetting({ overnight: e.target.checked })}
                className="accent-[hsl(var(--accent-base))]"
              />
              <Moon className="h-3.5 w-3.5" />
              Install overnight ({settings.night_from}–{settings.night_to} AM) when {agent} is idle
            </label>
            <span>These two save as you change them.</span>
          </div>
        )}

        {status && !status.tray && (
          <p className="flex items-start gap-1.5 text-xs text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            The Dark Horse app isn&apos;t running, so these buttons can&apos;t work. Open Dark Horse from the Start menu.
          </p>
        )}
        {error && <p className="text-xs text-red-400">{error}</p>}

        {pending && job?.id !== pending && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />
            {pendingAction === "update" || pendingAction === "rollback" ? "Opening the updater window…" : "Starting…"}
          </p>
        )}

        {showJob && job && job.id !== pending && (
          <div className="rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] p-3">
            <div className="mb-2 text-xs font-medium">
              {job.state === "running" ? `${ACTION_LABEL[job.action] ?? "Working on"} ${agent}…` : `${ACTION_LABEL[job.action] ?? "Working on"} ${agent}`}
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
