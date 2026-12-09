"use client";
import { useEffect, useState } from "react";
import { Power } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function ShutdownCard({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<{ console: boolean; darkHorse: boolean; hermes: boolean; circle: boolean } | null>(null);
  const [statusError, setStatusError] = useState("");

  async function refreshStatus() {
    try {
      const response = await fetch("/api/system/shutdown", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Couldn’t check system status.");
      setStatus(result);
      setStatusError("");
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : "Couldn’t check system status.");
    }
  }

  useEffect(() => { void refreshStatus(); }, []);

  async function shutdown() {
    if (!window.confirm("Fully close Agentic OS? This will close Dark Horse, stop the Hermes gateway, and remove Celeste’s floating circle. Windows will stay on. Reopen Dark Horse from the Start menu; the circle will return when Dark Horse starts.")) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/system/shutdown", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Shutdown request failed.");
      setMessage("Shutdown requested. This window will close shortly.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Shutdown request failed.");
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-sm font-medium">Shut down Agentic OS</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">Close Dark Horse, stop the Hermes gateway, and remove Celeste’s floating circle. Windows stays on; reopen Dark Horse from the Start menu.</p>
        <div className="rounded-md border border-border/60 p-3" aria-live="polite">
          <p className="mb-2 font-medium">Current status</p>
          {status ? <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>Dark Horse</span><span>{status.darkHorse ? "Running" : "Not detected"}</span>
            <span>Console</span><span>{status.console ? "Running" : "Not detected"}</span>
            <span>Hermes gateway</span><span>{status.hermes ? "Running" : "Not detected"}</span>
            <span>Celeste floating circle</span><span>{status.circle ? "Running" : "Not detected"}</span>
          </div> : <p className="text-xs text-muted-foreground">{statusError || "Checking…"}</p>}
          <button type="button" onClick={() => void refreshStatus()} className="mt-2 text-xs text-primary underline underline-offset-2">Refresh status</button>
        </div>
        <button type="button" onClick={() => void shutdown()} disabled={busy}
          className="inline-flex items-center gap-2 rounded-md border border-red-500/40 px-3 py-2 font-medium text-red-400 hover:bg-red-500/10 disabled:opacity-60">
          <Power className="h-4 w-4" />{busy ? "Shutting down…" : "Shut down Agentic OS"}
        </button>
        {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
      </CardContent>
    </Card>
  );
}
