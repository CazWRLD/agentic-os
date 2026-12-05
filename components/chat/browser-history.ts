"use client";

/**
 * Sites you've visited in the browser panel, kept in this browser's localStorage,
 * so the address bar can suggest them as you type (most visited and most recent first).
 */

export type Visit = { url: string; title?: string; count: number; last: number };

const KEY = "darkhorses.browser.history";
const MAX = 400;

function read(): Visit[] {
  if (typeof window === "undefined") return [];
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.url === "string") : [];
  } catch {
    return [];
  }
}

function write(list: Visit[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
    window.dispatchEvent(new Event("darkhorses-history"));
  } catch { /* storage full or off: history is a nice-to-have */ }
}

/** Pages that aren't worth suggesting: searches the panel made up from words you typed. */
function skip(url: string) {
  return /^https:\/\/(www\.bing\.com\/search\?q=|en\.wikipedia\.org\/w\/index\.php\?search=)/.test(url);
}

export function remember(url: string) {
  if (skip(url)) return;
  const list = read();
  const hit = list.find((v) => v.url === url);
  const now = Date.now();
  const next = hit
    ? [{ ...hit, count: hit.count + 1, last: now }, ...list.filter((v) => v !== hit)]
    : [{ url, count: 1, last: now }, ...list];
  write(next);
}

export function forget(url: string) {
  write(read().filter((v) => v.url !== url));
}

export function hostOf(url: string) {
  try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; }
}

/** What's left of a URL to show once the scheme is dropped: "login.tailscale.com/admin". */
export function bare(url: string) {
  return url.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
}

/** Frecency: visits count, recent visits count more. */
function score(v: Visit, now: number) {
  const days = (now - v.last) / 86_400_000;
  const recency = days < 1 ? 4 : days < 7 ? 2 : days < 30 ? 1 : 0.5;
  return v.count * recency;
}

/**
 * Suggestions for what's typed: sites whose address starts with it first, then
 * any whose address contains it, ranked by how often and how lately you went.
 * Each site's front page is offered too, so typing "tail" offers "login.tailscale.com".
 */
export function suggest(typed: string, limit = 6): Visit[] {
  const q = typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
  const now = Date.now();
  const list = read();
  // Fold visits into their sites as well, so a site you went to through many pages ranks as one.
  const sites = new Map<string, Visit>();
  for (const v of list) {
    let origin: string;
    try { origin = new URL(v.url).origin + "/"; } catch { continue; }
    const s = sites.get(origin);
    if (s) { s.count += v.count; s.last = Math.max(s.last, v.last); }
    else sites.set(origin, { url: origin, count: v.count, last: v.last });
  }
  const pool = new Map<string, Visit>();
  for (const v of [...list, ...sites.values()]) {
    const have = pool.get(v.url);
    if (!have || have.count < v.count) pool.set(v.url, v);
  }
  const rows = [...pool.values()].map((v) => {
    const b = bare(v.url).toLowerCase();
    const host = hostOf(v.url).toLowerCase();
    const title = (v.title ?? "").toLowerCase();
    let rank = -1;
    if (!q) rank = 1;
    else if (b.startsWith(q)) rank = 3;
    else if (host.split(".").some((part) => part.startsWith(q))) rank = 2;
    else if (b.includes(q) || title.includes(q)) rank = 1;
    return { v, rank, s: score(v, now) };
  }).filter((r) => r.rank > 0 && bare(r.v.url).toLowerCase() !== q);
  rows.sort((a, b) => b.rank - a.rank || b.s - a.s || a.v.url.length - b.v.url.length);
  return rows.slice(0, limit).map((r) => r.v);
}
