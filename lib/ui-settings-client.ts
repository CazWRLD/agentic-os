"use client";
/**
 * Browser side of lib/ui-settings.ts. start() runs once per window (from <SettingsSync>):
 * it loads the saved settings into localStorage, then saves every later change to a
 * synced key. saveNow() is the Settings page's Save button.
 */
import { SYNCED, SYNCED_KEYS, UI_SETTINGS_EVENT, type UiSettingsStatus } from "./ui-settings";

const RELOADED = "aos.ui-settings.reloaded"; // sessionStorage: reload at most once per window
const DEBOUNCE_MS = 800;

let token = "";
let started = false;
let ready = false; // the saved copy has been loaded; until then nothing is sent (mount-time defaults must not win)
let timer: ReturnType<typeof setTimeout> | null = null;
let status: UiSettingsStatus = { state: "idle" };
let rawSet: (k: string, v: string) => void = () => {};

function announce(s: UiSettingsStatus) {
  status = s;
  window.dispatchEvent(new CustomEvent(UI_SETTINGS_EVENT, { detail: s }));
}

export function currentStatus(): UiSettingsStatus {
  return status;
}

function snapshot(): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const k of SYNCED_KEYS) {
    try { out[k] = localStorage.getItem(k); } catch { /* storage off */ }
  }
  return out;
}

async function send(values: Record<string, string | null>): Promise<void> {
  announce({ state: "saving" });
  try {
    const r = await fetch("/api/ui-settings", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ values }),
    });
    const d = (await r.json().catch(() => ({}))) as { saved_at?: number; error?: string };
    if (!r.ok) throw new Error(d.error ?? `save failed (${r.status})`);
    announce({ state: "saved", at: d.saved_at ?? Date.now() });
  } catch (e) {
    announce({ state: "error", error: (e as Error).message });
  }
}

function schedule() {
  if (!ready) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void send(snapshot()); }, DEBOUNCE_MS);
}

/** Save every synced setting now (the Settings page's Save button). */
export async function saveNow(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  await send(snapshot());
}

export function start(authToken: string): void {
  if (started || typeof window === "undefined") return;
  started = true;
  token = authToken;

  // Watch writes to the synced keys, wherever in the Console they come from.
  try {
    const proto = Object.getPrototypeOf(localStorage) as Storage;
    const set = proto.setItem;
    const remove = proto.removeItem;
    rawSet = (k, v) => set.call(localStorage, k, v);
    proto.setItem = function (this: Storage, k: string, v: string) {
      set.call(this, k, v);
      if (this === localStorage && SYNCED.has(k)) schedule();
    };
    proto.removeItem = function (this: Storage, k: string) {
      remove.call(this, k);
      if (this === localStorage && SYNCED.has(k)) schedule();
    };
  } catch { /* storage off: settings still work for this window */ }

  void (async () => {
    try {
      const r = await fetch("/api/ui-settings", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      const saved = (await r.json()) as { values: Record<string, string>; saved_at: number | null };
      let changed = false;
      let missing = false;
      for (const k of SYNCED_KEYS) {
        const mine = localStorage.getItem(k);
        const theirs = saved.values[k];
        if (theirs === undefined) { if (mine !== null) missing = true; continue; }
        if (mine !== theirs) { rawSet(k, theirs); changed = true; }
      }
      ready = true;
      if (changed && sessionStorage.getItem(RELOADED) !== "1") {
        // Pages already drew themselves from the old values: start them again from the saved ones.
        sessionStorage.setItem(RELOADED, "1");
        window.location.reload();
        return;
      }
      if (missing) schedule(); // first run: keep what this window has
      else announce({ state: "saved", at: saved.saved_at ?? undefined });
    } catch {
      ready = true; // Console unreachable: keep working; later changes try to save again
    }
  })();
}
