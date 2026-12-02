/**
 * A window onto the assistant's own browser.
 *
 * Hermes drives a headless Chrome (one user-data dir per session under the
 * temp folder, named agent-browser-chrome-*). Chrome writes its debugging
 * port to DevToolsActivePort there, so the Console can find the browser that
 * is running right now, list its tabs and take a screenshot over the Chrome
 * DevTools Protocol. Nothing here drives the browser: it only looks.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Target = { id: string; type: string; url: string; title: string; webSocketDebuggerUrl?: string };

type Frame = { url: string; title: string; image: string; tabs: { url: string; title: string }[]; at: number };

export type AgentView =
  /** `last`: the last frame seen, kept because the browser closes between steps. */
  | { live: false; reason: string; last?: Frame }
  | ({ live: true } & Frame);

const PREFIX = "agent-browser-chrome-";

const g = globalThis as unknown as { __aosAgentPort?: number; __aosAgentLast?: Frame };

async function listTargets(port: number): Promise<Target[] | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1200), cache: "no-store" });
    return r.ok ? ((await r.json()) as Target[]) : null;
  } catch { return null; }
}

/** Candidate debugging ports, newest browser first. */
function candidatePorts(): number[] {
  const tmp = os.tmpdir();
  let dirs: { dir: string; m: number }[] = [];
  try {
    dirs = fs.readdirSync(tmp, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith(PREFIX))
      .map((d) => {
        const dir = path.join(tmp, d.name);
        let m = 0;
        try { m = fs.statSync(path.join(dir, "DevToolsActivePort")).mtimeMs; } catch { /* not running */ }
        return { dir, m };
      })
      .filter((d) => d.m > 0)
      .sort((a, b) => b.m - a.m)
      .slice(0, 6);
  } catch { return []; }
  const ports: number[] = [];
  for (const { dir } of dirs) {
    try {
      const port = Number(fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0]);
      if (port > 0) ports.push(port);
    } catch { /* gone */ }
  }
  return ports;
}

const isPage = (t: Target) => t.type === "page" && !/^(devtools|chrome-extension|chrome):/.test(t.url);
const isBlank = (u: string) => u === "about:blank" || u === "" || u.startsWith("chrome://newtab");

/**
 * The newest browser that has a real page open. A browser left on blank tabs
 * (one starting up, or an orphan from a cancelled run) doesn't count.
 */
async function findBrowser(): Promise<{ port: number; pages: Target[] } | null> {
  const tried = new Set<number>();
  for (const port of candidatePorts()) {
    if (tried.has(port)) continue;
    tried.add(port);
    const pages = (await listTargets(port))?.filter(isPage) ?? [];
    if (pages.some((p) => !isBlank(p.url))) { g.__aosAgentPort = port; return { port, pages }; }
  }
  g.__aosAgentPort = undefined;
  return null;
}

/** One CDP call over the page's websocket. */
function cdp<T>(wsUrl: string, method: string, params: Record<string, unknown>, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const done = (fn: () => void) => { clearTimeout(timer); try { ws.close(); } catch { /* closed */ } fn(); };
    const timer = setTimeout(() => done(() => reject(new Error("timed out"))), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data)) as { id?: number; result?: T; error?: { message: string } };
        if (m.id !== 1) return;
        if (m.error) done(() => reject(new Error(m.error!.message)));
        else done(() => resolve(m.result as T));
      } catch { /* other traffic */ }
    };
    ws.onerror = () => done(() => reject(new Error("can't reach the browser")));
  });
}

/** What the assistant's browser shows right now. */
export async function agentView(): Promise<AgentView> {
  const b = await findBrowser();
  const last = g.__aosAgentLast;
  if (!b) return { live: false, reason: "The browser isn't open right now. It opens while the assistant browses and closes between steps.", last };
  // /json/list puts the most recently focused page first; skip blank tabs when there's a real one.
  const page = b.pages.find((p) => !isBlank(p.url)) ?? b.pages[0];
  if (!page.webSocketDebuggerUrl) return { live: false, reason: "The browser is busy. Try again in a moment.", last };
  try {
    const shot = await cdp<{ data: string }>(page.webSocketDebuggerUrl, "Page.captureScreenshot", { format: "jpeg", quality: 62 });
    const frame: Frame = {
      url: page.url,
      title: page.title,
      image: `data:image/jpeg;base64,${shot.data}`,
      tabs: b.pages.filter((p) => !isBlank(p.url)).map((p) => ({ url: p.url, title: p.title })),
      at: Date.now(),
    };
    g.__aosAgentLast = frame;
    return { live: true, ...frame };
  } catch (e) {
    return { live: false, reason: `Couldn't take a look: ${(e as Error).message}.`, last };
  }
}
