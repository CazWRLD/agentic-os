// Tests for the operator-mode redesign's pure parts: spend aggregation (lib/spend-calc.ts),
// thread slash filters (lib/thread-filter.ts) and the theme list (lib/themes.ts).
// Run: node scripts/test_redesign.mjs   (Node 22.6+; strips the TypeScript types itself)

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "redesign-test-"));
for (const f of ["spend-calc", "thread-filter", "themes"]) writeFileSync(join(dir, `${f}.ts`), readFileSync(join(root, "lib", `${f}.ts`), "utf8"));
const load = (f) => import(pathToFileURL(join(dir, `${f}.ts`)).href);
const spend = await load("spend-calc");
const tf = await load("thread-filter");
const themes = await load("themes");

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

// A fixed "now": Dec 16 2026, 15:00 local.
const now = new Date(2026, 11, 16, 15, 0, 0).getTime();
const at = (daysAgo, hour = 12) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(hour, 0, 0, 0); return d.getTime() / 1000; };
const row = (o) => ({ title: "t", model: "claude-opus-5-5", source: "api_server", started_at: at(0), input_tokens: 10, output_tokens: 5, cache_read_tokens: 80, cache_write_tokens: 5, reasoning_tokens: 0, estimated_cost_usd: 1, actual_cost_usd: null, ...o });

test("window covers today plus the days before it, with no gaps", () => {
  const r = spend.buildSpend([], 7, now);
  assert.equal(r.daily.length, 7);
  assert.equal(r.daily.at(-1).day, "2026-12-16");
  assert.equal(r.daily[0].day, "2026-12-10");
  assert.equal(r.totals.cost, 0);
});

test("rows outside the window are left out, inside ones are summed per day and model", () => {
  const rows = [
    row({ started_at: at(0), estimated_cost_usd: 1.5 }),
    row({ started_at: at(1), estimated_cost_usd: 2, model: "gpt-6-luna" }),
    row({ started_at: at(6, 1), estimated_cost_usd: 0.25 }),
    row({ started_at: at(7), estimated_cost_usd: 100 }), // 8th day back: outside a 7-day window
  ];
  const r = spend.buildSpend(rows, 7, now);
  assert.equal(r.totals.sessions, 3);
  assert.equal(r.totals.cost, 3.75);
  assert.equal(r.daily.at(-1).cost, 1.5);
  assert.equal(r.daily.at(-2).cost, 2);
  assert.equal(r.daily[0].cost, 0.25);
  assert.deepEqual(r.models.map((m) => m.model), ["gpt-6-luna", "claude-opus-5-5"]);
  assert.equal(r.models[0].share, Math.round((2 / 3.75) * 1e4) / 1e4);
});

test("actual cost wins over the estimate; nulls count as zero; local models are free", () => {
  const r = spend.buildSpend([
    row({ actual_cost_usd: 0.5, estimated_cost_usd: 9 }),
    row({ model: "qwen3.5:9b-64k", estimated_cost_usd: 0 }),
    row({ model: null, estimated_cost_usd: null, input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null }),
  ], 30, now);
  assert.equal(r.totals.cost, 0.5);
  const q = r.models.find((m) => m.model === "qwen3.5:9b-64k");
  assert.ok(q.free);
  assert.ok(r.models.find((m) => m.model === "unknown"));
  assert.equal(r.totals.tokens, 200);
});

test("cache share and token kinds", () => {
  const r = spend.buildSpend([row({})], 7, now);
  assert.equal(r.totals.input, 10);
  assert.equal(r.totals.cacheRead, 80);
  assert.equal(r.totals.cacheShare, 0.8421);
});

test("costliest sessions are sorted and capped; untitled ones get a name", () => {
  const rows = Array.from({ length: 20 }, (_, i) => row({ title: i === 3 ? null : `s${i}`, estimated_cost_usd: i }));
  const r = spend.buildSpend(rows, 7, now, 12);
  assert.equal(r.sessions.length, 12);
  assert.equal(r.sessions[0].title, "s19");
  assert.ok(spend.buildSpend([row({ title: "  " })], 7, now).sessions[0].title === "Untitled session");
});

test("money and compact formatting", () => {
  assert.equal(spend.money(9458.2), "$9,458");
  assert.equal(spend.money(12.345), "$12.35");
  assert.equal(spend.money(0), "$0.00");
  assert.equal(spend.money(0.0042), "$0.0042");
  assert.equal(spend.compact(13_400_000_000), "13.4B");
  assert.equal(spend.compact(254_400_000), "254.4M");
  assert.equal(spend.compact(950), "950");
});

const rows = [
  { title: "Build Dark Horse redesign", state: "working" },
  { title: "Tear down reel", state: "done", sub: "finished the report" },
  { title: "Fix shutdown", state: "failed" },
  { title: "Ask about keys", state: "needs_you" },
  { title: "Old thing", state: "done", resolved: true },
  { title: "Trading bot", state: "working", project: "pabc123", projectName: "trading station" },
];
const pick = (q) => rows.filter((r) => tf.threadMatches(r, tf.parseThreadFilter(q))).map((r) => r.title);

test("plain text still searches title, status line and project", () => {
  assert.deepEqual(pick("reel"), ["Tear down reel"]);
  assert.deepEqual(pick("report"), ["Tear down reel"]);
  assert.deepEqual(pick("trading station"), ["Trading bot"]);
  assert.deepEqual(pick(""), rows.map((r) => r.title));
});

test("slash filters, aliases, and combining them", () => {
  assert.deepEqual(pick("/running"), ["Build Dark Horse redesign", "Trading bot"]);
  assert.deepEqual(pick("/working"), pick("/running"));
  assert.deepEqual(pick("/waiting"), ["Ask about keys"]);
  assert.deepEqual(pick("/done"), ["Tear down reel", "Old thing"]);
  assert.deepEqual(pick("/failed /waiting"), ["Fix shutdown", "Ask about keys"]); // states: any of them
  assert.deepEqual(pick("/running /project"), ["Trading bot"]); // other kinds: all of them
  assert.deepEqual(pick("/idle"), ["Tear down reel", "Fix shutdown"]);
  assert.deepEqual(pick("/resolved"), ["Old thing"]);
  assert.deepEqual(pick("/running dark"), ["Build Dark Horse redesign"]);
});

test("unknown slash words are reported, not searched", () => {
  const f = tf.parseThreadFilter("/nope reel");
  assert.deepEqual(f.unknown, ["/nope"]);
  assert.equal(f.text, "reel");
  assert.ok(f.active);
  assert.equal(tf.parseThreadFilter("   ").active, false);
});

test("themes: default is phosphor, cycling visits every look, old dark means Mission", () => {
  assert.equal(themes.DEFAULT_THEME, "phosphor");
  assert.deepEqual(themes.THEME_IDS, ["phosphor", "amber", "mission", "light"]);
  let t = "phosphor"; const seen = [];
  for (let i = 0; i < 4; i++) { t = themes.nextTheme(t); seen.push(t); }
  assert.deepEqual(seen, ["amber", "mission", "light", "phosphor"]);
  assert.equal(themes.themeLabel("dark"), "Mission");
  assert.equal(themes.nextTheme("dark"), "light");
});

test("every theme in lib/themes.ts has a token block in globals.css", () => {
  const css = readFileSync(join(root, "app/globals.css"), "utf8");
  for (const id of themes.THEME_IDS) {
    if (id === "light") { assert.match(css, /:root \{[\s\S]*?--bg-page/); continue; }
    assert.match(css, new RegExp(`\\.${id}[ ,{]`), `no .${id} block`);
  }
});

console.log(`\n${n} tests passed`);
