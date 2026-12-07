"use client";

import { useEffect, useState } from "react";
import { Check, Loader2, Save, Undo2 } from "lucide-react";
import { SETTINGS_EVENTS, applySettings, currentSettings, sameSettings, type SavedSettings } from "@/lib/settings-sync";

/** On every page load: put the settings saved on this PC back in use. */
export function RestoreSavedSettings({ token }: { token: string }) {
  useEffect(() => {
    fetch("/api/settings", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings?: SavedSettings | null } | null) => { if (d?.settings) applySettings(d.settings, true); })
      .catch(() => { /* Console restarting: this browser's own copy stays in use */ });
  }, [token]);
  return null;
}

/** The Save bar on the Settings page. Stays in view while you scroll. */
export function SaveSettingsBar({ token, initial }: { token: string; initial: SavedSettings | null }) {
  const [saved, setSaved] = useState(initial);
  const [now, setNow] = useState<SavedSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => setNow(currentSettings());
    load();
    SETTINGS_EVENTS.forEach((e) => window.addEventListener(e, load));
    return () => SETTINGS_EVENTS.forEach((e) => window.removeEventListener(e, load));
  }, []);

  const dirty = !!now && (!saved || !sameSettings(now, saved));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ settings: currentSettings() }),
      });
      const d = (await r.json().catch(() => ({}))) as { settings?: SavedSettings; error?: string };
      if (!r.ok || !d.settings) throw new Error(d.error ?? `request failed (${r.status})`);
      setSaved(d.settings);
    } catch (e) {
      setError(`Not saved. ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sticky top-2 z-20 mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] px-4 py-2.5 shadow-lg">
      <p role="status" className={`flex-1 text-sm ${error ? "text-red-400" : "text-[hsl(var(--fg-dim))]"}`}>
        {error ?? (!now ? "Checking…"
          : !dirty ? "Saved on this PC. These come back every time Dark Horse opens."
          : saved ? "Unsaved changes. Save to keep them, or they go back next time Dark Horse loads."
          : "Not saved on this PC yet. Save to keep your settings.")}
      </p>
      {saved && dirty && (
        <button type="button" onClick={() => { setError(null); applySettings(saved, false); }} disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-3 py-1.5 text-sm disabled:opacity-50">
          <Undo2 className="h-4 w-4" /> Undo
        </button>
      )}
      <button type="button" onClick={() => void save()} disabled={!dirty || busy}
        className="inline-flex items-center gap-1.5 rounded-md bg-[hsl(var(--accent-base))] px-3 py-1.5 text-sm font-medium text-white disabled:cursor-default disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : dirty || !now ? <Save className="h-4 w-4" /> : <Check className="h-4 w-4" />}
        {dirty || !now ? "Save settings" : "Saved"}
      </button>
    </div>
  );
}
