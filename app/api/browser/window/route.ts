import { NextRequest, NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { validateToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * POST /api/browser/window  { action, url?, hwnd?, rect? }  ->  { ok, hwnd }
 *
 * The browser panel's real windows. A site that won't load in a frame opens in an
 * Edge app window (your normal profile, so sign-ins work) placed right over the
 * panel. The app window itself silently refuses pop-ups, so the server opens it.
 *   open  { url, rect }   focus { hwnd }   place { hwnd, rect }   show { hwnd }   park { hwnd }
 *   fit { hwnd, rect }  (the panel's lock: snaps the window back over the panel, no focus change)
 *   close { hwnd }   alive { hwnd }   capture { hwnd?, rect } -> { ok, image } (the panel as a ~1280px JPEG data URL)
 * While shown, the page window is owned by the app window, so the chat can't cover it.
 * rect is in physical screen pixels: { x, y, w, h }.
 */
const SCRIPT = join(process.cwd(), "scripts", "browser_window.py");
const PYTHON = process.env.AGENTIC_OS_PYTHON || (process.platform === "win32" ? "python" : "python3");

type Rect = { x: number; y: number; w: number; h: number };

function run(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(PYTHON, [SCRIPT, ...args], { timeout: 20_000, maxBuffer: 16 << 20, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } },
      (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(String(out).trim())));
  });
}

const n = (v: unknown) => String(Math.round(Number(v) || 0));

/**
 * One real window at a time: opening a page closes the window opened before it, so pages never
 * pile up as duplicate windows (other tabs, a reloaded panel, the orb). Kept on disk so a
 * restarted Console still closes the window it opened last.
 */
const OPENED = join(homedir(), ".hermes", "agentic-os", "browser-windows.json");
type Opened = { hwnd: number; pid: number };
function openedWindows(): Opened[] {
  try {
    return (JSON.parse(readFileSync(OPENED, "utf8")) as Opened[]).filter((o) => Number.isInteger(o?.hwnd) && o.hwnd > 0 && Number.isInteger(o?.pid) && o.pid > 0);
  } catch { return []; }
}
function saveOpened(list: Opened[]) {
  try { mkdirSync(join(homedir(), ".hermes", "agentic-os"), { recursive: true }); writeFileSync(OPENED, JSON.stringify(list), "utf8"); } catch { /* best effort */ }
}
/** Close the page windows opened before (only if each is still that same Edge window). */
async function closeOpened(keepTradingView = false) {
  for (const o of openedWindows()) await run(["close_if_ours", String(o.hwnd), String(o.pid), keepTradingView ? "1" : "0"]).catch(() => "");
  saveOpened([]);
}

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (process.platform !== "win32") return NextResponse.json({ ok: false, error: "real windows open on Windows only" });
  const body = (await req.json().catch(() => ({}))) as { action?: string; url?: string; hwnd?: number; rect?: Rect; win?: Rect };
  const r = body.rect ?? { x: 120, y: 120, w: 1100, h: 800 };
  const rect = [n(r.x), n(r.y), n(r.w), n(r.h)];
  try {
    if (body.action === "open") {
      let url: URL;
      try { url = new URL(String(body.url ?? "")); } catch { return NextResponse.json({ ok: false, error: "not a URL" }, { status: 400 }); }
      if (url.protocol !== "http:" && url.protocol !== "https:") return NextResponse.json({ ok: false, error: "only http and https pages open" }, { status: 400 });
      // TradingView keeps one window of its own (the assistant drives it), so opening it again reuses that window.
      await closeOpened(/(^|\.)tradingview\.com$/i.test(url.hostname));
      const hwnd = Number(await run(["open", url.toString(), ...rect]));
      const pid = hwnd > 0 ? Number(await run(["pid", String(hwnd)]).catch(() => "0")) : 0;
      if (hwnd > 0 && pid > 0) saveOpened([{ hwnd, pid }]);
      return NextResponse.json({ ok: hwnd > 0, hwnd });
    }
    if (body.action === "capture") {
      // What the panel shows right now, for the chat message being sent. It only lives in this
      // response and that message's request: never written to disk or logged here.
      // win: the app window's own rect, so the right one is captured when two are open.
      const win = body.win ? [n(body.win.x), n(body.win.y), n(body.win.x + body.win.w), n(body.win.y + body.win.h)] : [];
      const out = await run(["capture", String(Math.max(0, Math.floor(Number(body.hwnd) || 0))), ...rect, ...win]);
      if (!/^[A-Za-z0-9+/=]{100,}$/.test(out)) return NextResponse.json({ ok: false, error: "no picture" });
      return NextResponse.json({ ok: true, image: `data:image/jpeg;base64,${out}` }, { headers: { "cache-control": "no-store" } });
    }
    const hwnd = Math.floor(Number(body.hwnd));
    if (!(hwnd > 0)) return NextResponse.json({ ok: false, error: "no window" }, { status: 400 });
    const action = body.action;
    if (action !== "focus" && action !== "close" && action !== "alive" && action !== "place" && action !== "fit" && action !== "show" && action !== "park") {
      return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
    }
    const out = await run(action === "place" || action === "fit" ? [action, String(hwnd), ...rect] : [action, String(hwnd)]);
    return NextResponse.json({ ok: out === "1", hwnd });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
