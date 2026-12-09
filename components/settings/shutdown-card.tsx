"use client";
import { useState } from "react";
import { Power } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function ShutdownCard({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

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
        <button type="button" onClick={() => void shutdown()} disabled={busy}
          className="inline-flex items-center gap-2 rounded-md border border-red-500/40 px-3 py-2 font-medium text-red-400 hover:bg-red-500/10 disabled:opacity-60">
          <Power className="h-4 w-4" />{busy ? "Shutting down…" : "Shut down Agentic OS"}
        </button>
        {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
      </CardContent>
    </Card>
  );
}
