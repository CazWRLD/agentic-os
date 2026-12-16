// Tests for lib/fallback-tiers.ts (the model-health banner's view of the tiered fallback chain).
// Run: node scripts/test_fallback_tiers.mjs   (Node 22.6+; strips the TypeScript types itself)

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ft = await import(pathToFileURL(join(root, "lib", "fallback-tiers.ts")).href);

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

const NOW = 1_800_000_000_000;
const fresh = (entries, live = true) => ({ checked_at: NOW / 1000 - 60, live, entries });
const providers = () => [
  { provider: "anthropic", model: "claude-opus-5-5", role: "primary", state: "down", reason: "rate limited" },
  { provider: "openrouter", model: "anthropic/claude-sonnet-5.5", role: "fallback", state: "unknown" },
  { provider: "gemini", model: "gemini-3.8-flash", role: "fallback", state: "unknown" },
  { provider: "nous", model: "openai/gpt-6-astra-pro", role: "fallback", state: "unknown" },
];
const check = [
  { provider: "openrouter", model: "anthropic/claude-sonnet-5.5", tier: "backup", status: "live_auth", ready: false },
  { provider: "gemini", model: "gemini-3.8-flash", tier: "burst", status: "ready", ready: true },
  { provider: "nous", model: "openai/gpt-6-astra-pro", tier: "reserve", status: "auth", ready: false },
];

test("a failed check marks the fallback down with a plain reason and tier", () => {
  const out = ft.overlayFallbackStatus(providers(), fresh(check), NOW, "Run x.");
  assert.equal(out[1].state, "down");
  assert.equal(out[1].tier, "backup");
  assert.match(out[1].reason, /openrouter rejected its sign-in or key/);
  assert.equal(out[1].fix, "Run x.");
  assert.equal(out[3].state, "down");
});
test("a live pass upgrades to ok; the primary is never touched", () => {
  const out = ft.overlayFallbackStatus(providers(), fresh(check), NOW, "");
  assert.equal(out[2].state, "ok");
  assert.equal(out[2].tier, "burst");
  assert.deepEqual(out[0], providers()[0]);
});
test("a static pass proves nothing about answering: state stays unknown", () => {
  const out = ft.overlayFallbackStatus(providers(), fresh(check, false), NOW, "");
  assert.equal(out[2].state, "unknown");
});
test("stale or missing checks change nothing", () => {
  const stale = { checked_at: NOW / 1000 - 2 * 24 * 3600, live: true, entries: check };
  assert.deepEqual(ft.overlayFallbackStatus(providers(), stale, NOW, ""), providers());
  assert.deepEqual(ft.overlayFallbackStatus(providers(), null, NOW, ""), providers());
  assert.equal(ft.tierSummary(stale, NOW), null);
});
test("tier summary reads like a status line", () => {
  assert.equal(ft.tierSummary(fresh(check), NOW), "backup down, burst 1/1 up, reserve down");
});
test("parse rejects junk and drops malformed entries", () => {
  assert.equal(ft.parseFallbackStatus(null), null);
  assert.equal(ft.parseFallbackStatus({ entries: [] }), null);
  const p = ft.parseFallbackStatus({ checked_at: 1, live: 1, entries: [check[0], { provider: 3 }, null] });
  assert.equal(p.entries.length, 1);
  assert.equal(p.live, true);
});
test("reasons cover the statuses Hermes reports", () => {
  const r = (status) => ft.reasonFor({ provider: "p", model: "m", tier: "burst", status, ready: false });
  assert.match(r("live_billing"), /out of credits/);
  assert.match(r("live_rate_limit"), /rate limiting/);
  assert.match(r("live_timeout"), /didn't answer/);
  assert.match(r("live_model_not_found"), /doesn't serve m/);
  assert.match(r("weird"), /failed its last check \(weird\)/);
});

console.log(`\n${n} passed`);
