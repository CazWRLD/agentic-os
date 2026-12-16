"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, RefreshCw, WifiOff, X } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * One slim bar under the top bar when something the user depends on is broken:
 * the Console itself is unreachable (restarting), Hermes is down, or the model
 * provider is failing (expired sign-in, rejected key, no credits). Also offers a
 * reload when the Console restarted onto a new build. Polls /api/health?full=1.
 */

type Health = {
  build?: { build_id: string | null };
  gateway?: { running: boolean };
  outbox?: number;
  model?: { state: "ok" | "degraded" | "down" | "unknown"; summary: string; fix?: string };
  settings?: { state: "ok" | "damaged" | "unknown"; missing: string[]; summary?: string; lastGood?: number };
  celeste_job?: { action: string; state: string; step?: string } | null;
};

type Notice = { key: string; tone: "error" | "warn" | "info"; title: string; fix?: string; action?: "reload" | "settings"; canKeep?: boolean };

const POLL_MS = 45_000;
const RETRY_MS = 4_000;

/** Render `code` spans inside a fix line. */
function Fix({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("`") && p.endsWith("`") ? (
          <code key={i} className="rounded bg-black/30 px-1 py-px font-mono text-[11px]">{p.slice(1, -1)}</code>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

export function SystemBanner({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const buildRef = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const check = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    let next: Notice | null = null;
    let delay = POLL_MS;
    try {
      const r = await fetch("/api/health?full=1", { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      const h = (await r.json()) as Health;
      if (h.outbox !== undefined) window.dispatchEvent(new CustomEvent("aos:outbox", { detail: h.outbox }));
      const id = h.build?.build_id ?? null;
      if (buildRef.current && id && id !== buildRef.current) {
        // A page left on the old build runs old code against the new server (a new
        // feature, like approval cards, silently never shows). Reload on our own
        // when nothing is in flight; otherwise offer it and check again soon.
        if (!document.documentElement.dataset.aosBusy) {
          window.location.reload();
          return;
        }
        next = { key: `build:${id}`, tone: "info", title: "Dark Horse restarted on a newer build. It reloads when you're done here.", action: "reload" };
        delay = 10_000;
      } else {
        if (!buildRef.current) buildRef.current = id;
        if (h.celeste_job?.state === "running") {
          next = {
            key: `job:${h.celeste_job.action}`,
            tone: "info",
            title: h.celeste_job.action === "update" ? "Celeste is updating. She'll be back in a few minutes."
              : h.celeste_job.action === "restart" ? "Celeste is restarting." : "Checking for a Celeste update…",
            fix: h.celeste_job.step ? `Now: ${h.celeste_job.step}. Details in Settings.` : undefined,
          };
          delay = 5_000;
        } else if (h.settings?.state === "damaged") {
          // Before the gateway and model notices: a gutted settings file causes both.
          const when = h.settings.lastGood
            ? new Date(h.settings.lastGood).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
            : null;
          next = {
            key: `settings:${h.settings.summary}`,
            tone: "error",
            title: h.settings.summary ?? "Celeste's settings file is damaged.",
            fix: when ? `Last good copy: ${when}. Restoring keeps the current file too.` : undefined,
            action: "settings",
            canKeep: h.settings.missing.length > 0,
          };
        } else if (h.gateway && !h.gateway.running) {
          next = {
            key: "gateway",
            tone: "error",
            title: "Hermes offline — reconnecting",
            fix: h.outbox ? `${h.outbox} message${h.outbox === 1 ? "" : "s"} queued on disk and will send when it reconnects.` : "Chat history, threads, the browser panel and vault stay available offline.",
          };
        } else if (h.model && (h.model.state === "down" || h.model.state === "degraded")) {
          next = {
            key: `model:${h.model.summary}`,
            tone: h.model.state === "down" ? "error" : "warn",
            title: h.model.summary,
            fix: h.model.fix,
          };
        }
      }
    } catch {
      next = { key: "offline", tone: "warn", title: "Lost the connection to the Console. Reconnecting…" };
      delay = RETRY_MS;
    }
    setNotice(next);
    timer.current = setTimeout(check, delay);
  }, []);

  useEffect(() => {
    try { setDismissed(sessionStorage.getItem("aos-banner-dismissed")); } catch { /* storage off */ }
    void check();
    const onFocus = () => void check();
    // Chat and the voice dock fire this after a turn fails, so the bar shows the cause at once.
    window.addEventListener("focus", onFocus);
    window.addEventListener("aos:health", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("aos:health", onFocus);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [check]);

  async function fixSettings(action: "restore" | "accept") {
    if (action === "accept" && !window.confirm("Keep the settings as they are now? The missing sections won't be flagged again.")) return;
    setBusy(true);
    setFailed(null);
    try {
      const r = await fetch("/api/system/settings-guard", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ action }),
      });
      const out = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) setFailed(out.error ?? "That didn't work. Try again.");
    } catch {
      setFailed("Couldn't reach the Console. Try again.");
    }
    setBusy(false);
    await check();
  }

  if (!notice || notice.key === dismissed) return null;
  const Icon = notice.key === "offline" ? WifiOff : notice.action === "reload" ? RefreshCw : AlertTriangle;

  return (
    <div
      role={notice.tone === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 border-b px-6 py-2 text-xs",
        notice.tone === "error" && "border-red-500/30 bg-red-500/10 text-red-200",
        notice.tone === "warn" && "border-amber-500/30 bg-amber-500/10 text-amber-100",
        notice.tone === "info" && "border-[hsl(var(--accent-base)/0.3)] bg-[hsl(var(--accent-base)/0.10)] text-[hsl(var(--fg-primary))]",
      )}
    >
      <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", notice.key === "offline" && "animate-pulse")} />
      <div className="min-w-0 flex-1 leading-relaxed">
        <span className="font-medium">{notice.title}</span>
        {notice.fix && (
          <span className="ml-1 opacity-90">
            <Fix text={notice.fix} />
          </span>
        )}
      </div>
      {notice.action === "settings" && (
        <>
          {failed && <span className="shrink-0">{failed}</span>}
          <button
            type="button"
            disabled={busy}
            onClick={() => void fixSettings("restore")}
            className="shrink-0 rounded border border-current/30 px-2 py-0.5 font-medium hover:bg-white/10 disabled:opacity-60"
          >
            {busy ? "Working…" : "Restore last good settings"}
          </button>
          {notice.canKeep && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void fixSettings("accept")}
              className="shrink-0 rounded px-2 py-0.5 opacity-80 hover:bg-white/10 hover:opacity-100 disabled:opacity-60"
            >
              Keep as is
            </button>
          )}
        </>
      )}
      {notice.action === "reload" && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="shrink-0 rounded border border-current/30 px-2 py-0.5 font-medium hover:bg-white/10"
        >
          Reload
        </button>
      )}
      {notice.key !== "offline" && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => {
            setDismissed(notice.key);
            try { sessionStorage.setItem("aos-banner-dismissed", notice.key); } catch { /* storage off */ }
          }}
          className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
