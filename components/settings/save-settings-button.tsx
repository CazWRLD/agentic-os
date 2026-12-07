"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2, Save } from "lucide-react";
import { UI_SETTINGS_EVENT, type UiSettingsStatus } from "@/lib/ui-settings";
import { currentStatus, saveNow } from "@/lib/ui-settings-client";

/** Settings page Save button: writes every setting to disk now and says when it last did. */
export function SaveSettingsButton() {
  const [s, setS] = useState<UiSettingsStatus>({ state: "idle" });
  const [clicked, setClicked] = useState(false);
  useEffect(() => {
    setS(currentStatus());
    const on = (e: Event) => setS((e as CustomEvent<UiSettingsStatus>).detail);
    window.addEventListener(UI_SETTINGS_EVENT, on);
    return () => window.removeEventListener(UI_SETTINGS_EVENT, on);
  }, []);
  useEffect(() => {
    if (!clicked || s.state === "saving") return;
    const t = setTimeout(() => setClicked(false), 2500);
    return () => clearTimeout(t);
  }, [clicked, s.state]);

  const when = s.at ? new Date(s.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : null;
  const note = s.state === "saving" ? "Saving…"
    : s.state === "error" ? `Not saved: ${s.error ?? "try again"}`
    : s.state === "saved" ? (when ? `Saved at ${when}` : "Saved")
    : "Changes save on their own";

  return (
    <div className="flex items-center gap-3">
      <span className={`text-xs ${s.state === "error" ? "text-red-400" : "text-[hsl(var(--fg-dim))]"}`} aria-live="polite">
        {s.state === "error" && <AlertTriangle className="mr-1 inline h-3 w-3" />}{note}
      </span>
      <button type="button" disabled={s.state === "saving"} onClick={() => { setClicked(true); void saveNow(); }}
        className="flex items-center gap-1.5 rounded-md bg-[hsl(var(--accent-base))] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60">
        {s.state === "saving" ? <Loader2 className="h-4 w-4 animate-spin" />
          : clicked && s.state === "saved" ? <Check className="h-4 w-4" /> : <Save className="h-4 w-4" />}
        {clicked && s.state === "saved" ? "Saved" : "Save settings"}
      </button>
    </div>
  );
}
