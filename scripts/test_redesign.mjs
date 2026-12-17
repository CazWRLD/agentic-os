// Tests for the visual redesign's pure parts: the reply footer (lib/turn-meta-format.ts), the
// page eyebrows (lib/kicker.ts), thread slash filters (lib/thread-filter.ts) and the theme list
// (lib/themes.ts), plus a check that no layout pages from the first pass came back.
// Run: node scripts/test_redesign.mjs   (Node 22.6+; strips the TypeScript types itself)

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "redesign-test-"));
for (const f of ["turn-meta-format", "kicker", "thread-filter", "themes"]) writeFileSync(join(dir, `${f}.ts`), readFileSync(join(root, "lib", `${f}.ts`), "utf8"));
const load = (f) => import(pathToFileURL(join(dir, `${f}.ts`)).href);
const tm = await load("turn-meta-format");
const kk = await load("kicker");
const tf = await load("thread-filter");
const themes = await load("themes");

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

const sess = (o) => ({ id: "run_7260680939af4a1c", model: "claude-opus-5-5", started_at: 1000, last_activity_at: 1242.4, ended_at: null,
  input_tokens: 38, output_tokens: 11214, cache_read_tokens: 855145, cache_write_tokens: 56959, estimated_cost_usd: 0.680256, actual_cost_usd: null, ...o });

test("reply footer: model, all tokens, Hermes' cost, run time", () => {
  const m = tm.metaFromRow(sess({}));
  assert.equal(m.tokens, 923356);
  assert.equal(m.seconds, 242);
  assert.deepEqual(tm.metaParts(m), ["opus-5.5", "923k tok", "$0.68", "4m 02s"]);
});

test("reply footer: actual cost wins, free and unpriced runs, missing times", () => {
  assert.equal(tm.metaFromRow(sess({ actual_cost_usd: 0.5 })).cost, 0.5);
  assert.deepEqual(tm.metaParts(tm.metaFromRow(sess({ model: "gpt-6-luna", estimated_cost_usd: 0, input_tokens: 35697, output_tokens: 249, cache_read_tokens: 0, cache_write_tokens: 0, last_activity_at: 1009 }))),
    ["gpt-6-luna", "36k tok", "free", "9s"]);
  const none = tm.metaFromRow(sess({ model: "stepfun/step-3.7-flash:free", estimated_cost_usd: null, input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null, last_activity_at: null }));
  assert.deepEqual(tm.metaParts(none), ["step-3.7-flash"]);
  assert.equal(tm.metaFromRow(sess({ last_activity_at: 900 })).seconds, null); // clock went backwards: unknown, not negative
});

test("reply footer: formatting edges", () => {
  assert.equal(tm.fmtTokens(950), "950 tok");
  assert.equal(tm.fmtTokens(3127524), "3.13M tok");
  assert.equal(tm.fmtCost(0.004), "<$0.01");
  assert.equal(tm.fmtCost(12.34), "$12.3");
  assert.equal(tm.fmtSeconds(3725), "1h 02m");
  assert.equal(tm.shortModel("claude-haiku-5-5"), "haiku-5.5");
  assert.ok(tm.RUN_ID.test("run_5f250f50490f46098bd4ad06947447eb"));
  assert.ok(!tm.RUN_ID.test("run_x'; DROP TABLE sessions;--"));
});

test("page eyebrows name the sidebar group and the page", () => {
  assert.equal(kk.kickerFor("/settings"), "// system / settings");
  assert.equal(kk.kickerFor("/skills/caio"), "// work / skills / caio");
  assert.equal(kk.kickerFor("/wiki/a/b/c"), "// brain / wiki / a");
  assert.equal(kk.kickerFor("/"), "// daily / brain");
  assert.equal(kk.kickerFor("/somewhere-new"), "// somewhere-new");
});

test("the first pass's extra pages and nav entries are gone (layout stays as it was)", () => {
  for (const f of ["app/control/page.tsx", "app/spend/page.tsx", "app/api/control/route.ts", "app/api/spend/route.ts"]) assert.ok(!existsSync(join(root, f)), `${f} should not exist`);
  const nav = readFileSync(join(root, "components/nav.tsx"), "utf8");
  assert.ok(!/href: "\/(control|spend)"/.test(nav));
});

test("PageHeader stays for pages that use it (Steer) and opts out of the automatic eyebrow", () => {
  const ph = readFileSync(join(root, "components/page-header.tsx"), "utf8");
  assert.ok(ph.includes("data-no-kicker"));
  assert.ok(readFileSync(join(root, "components/page-kicker.tsx"), "utf8").includes("[data-no-kicker]"));
  assert.equal(kk.kickerFor("/steer"), "// write / steer");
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
