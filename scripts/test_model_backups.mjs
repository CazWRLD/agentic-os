// Tests for Model backups: safe .env edits and key checks (lib/env-file.ts), the backup/restore/guard
// store (lib/env-store.ts) and status wording (lib/backups-catalog.ts).
// Run: node scripts/test_model_backups.mjs   (Node 22.6+; strips the TypeScript types itself)
// Works in a throwaway Hermes home inside a temp folder. The real profile is never touched.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(root, ".tmp-backups-"));
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

// Fake keys with the right shapes (not real credentials).
const OR_KEY = "sk-or-v1-" + "0123456789abcdef".repeat(4);
const ANT_KEY = "sk-ant-api03-" + "A".repeat(95) + "-AAAAAA";
const ABL_KEY = "ak_" + "x".repeat(43);
const GEM_KEY = "AIza" + "B".repeat(35);

const ENV = [
  "# Hermes profile settings",
  "# keep these private",
  "",
  "# OpenRouter",
  "OPENROUTER_API_KEY=",
  "",
  "API_SERVER_ENABLED=true",
  "API_SERVER_KEY=abc123",
  `ABLIT_KEY=${ABL_KEY}`,
  `GEMINI_API_KEY=${GEM_KEY}`,
  "GOOGLE_API_KEY=your_google_key_here",
  "TERMINAL_TIMEOUT=60",
  "# trailing comment",
  "",
].join("\r\n");

try {
  const home = join(dir, "hermes");
  mkdirSync(home);
  Object.assign(process.env, {
    USERPROFILE: dir, HOME: dir, HERMES_HOME: home, HERMES_PROFILE: "default",
    AGENTIC_OS_CONFIG: join(dir, "config.json"), AGENTIC_OS_HOME: join(dir, "aos"),
  });
  for (const f of ["config", "hermes-profile", "env-file", "env-store", "backups-catalog"]) {
    writeFileSync(join(dir, `${f}.ts`), readFileSync(join(root, "lib", `${f}.ts`), "utf8").replace(/from "\.\/([\w-]+)"/g, 'from "./$1.ts"'));
  }
  const ef = await import(pathToFileURL(join(dir, "env-file.ts")).href);
  const store = await import(pathToFileURL(join(dir, "env-store.ts")).href);
  const cat = await import(pathToFileURL(join(dir, "backups-catalog.ts")).href);

  // ---------------------------------------------------------------- env-file
  await test("setEnvKey changes only the target line and keeps CRLF", () => {
    const after = ef.setEnvKey(ENV, "OPENROUTER_API_KEY", OR_KEY);
    const a = after.split("\r\n"), b = ENV.split("\r\n");
    assert.equal(a.length, b.length);
    const diff = a.map((l, i) => (l === b[i] ? null : i)).filter((i) => i !== null);
    assert.deepEqual(diff, [4]);
    assert.equal(a[4], `OPENROUTER_API_KEY=${OR_KEY}`);
    assert.ok(ef.verifyEnvChange(ENV, after, "OPENROUTER_API_KEY", OR_KEY).ok);
  });

  await test("setEnvKey appends a missing key without touching the rest", () => {
    const after = ef.setEnvKey(ENV, "DEEPSEEK_API_KEY", "sk-" + "d".repeat(32));
    assert.ok(after.startsWith(ENV));
    assert.ok(ef.verifyEnvChange(ENV, after, "DEEPSEEK_API_KEY").ok);
  });

  await test("verifyEnvChange refuses a write that drops unrelated keys (tonight's cleanup)", () => {
    const wiped = ENV.split("\r\n").filter((l) => !/^(API_SERVER_KEY|ABLIT_KEY|GEMINI_API_KEY)=/.test(l)).join("\r\n");
    const after = ef.setEnvKey(wiped, "OPENROUTER_API_KEY", OR_KEY);
    const r = ef.verifyEnvChange(ENV, after, "OPENROUTER_API_KEY");
    assert.equal(r.ok, false);
    assert.deepEqual(r.lost.sort(), ["ABLIT_KEY", "API_SERVER_KEY", "GEMINI_API_KEY"]);
  });

  await test("verifyEnvChange refuses a write that breaks a comment line", () => {
    const after = ef.setEnvKey(ENV, "OPENROUTER_API_KEY", OR_KEY).replace("# keep these private", "keep these private");
    assert.equal(ef.verifyEnvChange(ENV, after, "OPENROUTER_API_KEY").ok, false);
  });

  await test("a multi-line value can't be written", () => {
    assert.throws(() => ef.setEnvKey(ENV, "OPENROUTER_API_KEY", "a\nB=c"));
  });

  await test("checkKey: an Anthropic key in the OpenRouter slot is rejected by name", () => {
    const r = ef.checkKey(ANT_KEY, "openrouter");
    assert.equal(r.ok, false);
    assert.match(r.error, /Anthropic key, not an OpenRouter one/);
  });

  await test("checkKey: OpenRouter's sample JavaScript is rejected as code", () => {
    const js = `fetch("https://openrouter.ai/api/v1/chat/completions", { headers: { Authorization: "Bearer ${OR_KEY}" } })`;
    const r = ef.checkKey(js, "openrouter");
    assert.equal(r.ok, false);
    assert.match(r.error, /quote|code|spaces/);
  });

  await test("checkKey: quotes, whitespace, NAME=value and cut-off keys are rejected", () => {
    assert.equal(ef.checkKey(`"${OR_KEY}"`, "openrouter").ok, false);
    assert.equal(ef.checkKey(` ${OR_KEY}`, "openrouter").ok, false);
    assert.match(ef.checkKey(`OPENROUTER_API_KEY=${OR_KEY}`, "openrouter").error, /part after the =/);
    assert.match(ef.checkKey(OR_KEY.slice(0, 60), "openrouter").error, /73|cut off/);
  });

  await test("checkKey accepts well-formed keys and masks them", () => {
    const r = ef.checkKey(OR_KEY, "openrouter");
    assert.ok(r.ok);
    assert.equal(r.masked, "sk-or-v1-… (73 characters)");
    assert.ok(ef.checkKey(ABL_KEY, "abliteration").ok);
    assert.ok(ef.checkKey(GEM_KEY, "gemini").ok);
    assert.ok(ef.checkKey("AQ." + "Ab".repeat(25), "gemini").ok);
    assert.equal(ef.checkKey(GEM_KEY, "abliteration").ok, false);
  });

  await test("maskSecret never shows more than a short prefix", () => {
    for (const k of [OR_KEY, ANT_KEY, ABL_KEY, GEM_KEY, "abcdefghijklmnopqrstuvwxyz0123456789"]) {
      const m = ef.maskSecret(k);
      const shown = m.split("…")[0];
      assert.ok(shown.length <= 9, m);
      assert.ok(!m.includes(k.slice(10, 20)), m);
    }
    assert.equal(ef.maskSecret(""), "empty");
  });

  await test("envProblems flags a misfiled key, a placeholder and a duplicate", () => {
    const bad = ENV.replace("OPENROUTER_API_KEY=", `OPENROUTER_API_KEY=${ANT_KEY}`) + "TERMINAL_TIMEOUT=90\r\n";
    const p = ef.envProblems(bad, { OPENROUTER_API_KEY: "openrouter", GOOGLE_API_KEY: "gemini", ABLIT_KEY: "abliteration" });
    const text = p.map((x) => x.problem).join(" | ");
    assert.match(text, /OPENROUTER_API_KEY: .*Anthropic key/);
    assert.match(text, /GOOGLE_API_KEY holds a placeholder/);
    assert.match(text, /TERMINAL_TIMEOUT is set 2 times/);
    assert.ok(!text.includes(ANT_KEY.slice(8, 30)), "a problem message leaked key text");
  });

  // ---------------------------------------------------------------- env-store
  const envFile = join(home, ".env");
  writeFileSync(envFile, ENV);
  const backups = () => readdirSync(join(home, "backups", "env"));

  await test("writeEnvKey backs up first, writes one key, and verifies", async () => {
    const g0 = store.envGuard(); // first look records the names (and keeps a copy)
    assert.equal(g0.state, "ok");
    const before = backups().length;
    const r = await store.writeEnvKey("OPENROUTER_API_KEY", OR_KEY, "test");
    assert.ok(r.ok, r.error);
    assert.equal(r.masked, "sk-or-v1-… (73 characters)");
    assert.equal(backups().length, before + 1);
    const saved = readFileSync(join(home, "backups", "env", r.backup), "utf8");
    assert.equal(saved, ENV, "the backup is the file from before");
    const now = readFileSync(envFile, "utf8");
    assert.ok(ef.verifyEnvChange(ENV, now, "OPENROUTER_API_KEY", OR_KEY).ok);
    assert.ok(!JSON.stringify(r).includes(OR_KEY), "the result leaked the key");
  });

  await test("writeEnvKey refuses an invalid name and leaves the file alone", async () => {
    const before = readFileSync(envFile, "utf8");
    const r = await store.writeEnvKey("bad name", "x", "test");
    assert.equal(r.ok, false);
    assert.equal(readFileSync(envFile, "utf8"), before);
  });

  await test("the guard notices keys wiped by hand and restores them in one step", async () => {
    const good = readFileSync(envFile, "utf8");
    const wiped = good.split("\r\n").filter((l) => !/^(API_SERVER_KEY|ABLIT_KEY|GEMINI_API_KEY|TERMINAL_TIMEOUT)=/.test(l)).join("\r\n");
    writeFileSync(envFile, wiped);
    const g = store.envGuard();
    assert.equal(g.state, "lost");
    assert.deepEqual(g.lost.sort(), ["ABLIT_KEY", "API_SERVER_KEY", "GEMINI_API_KEY", "TERMINAL_TIMEOUT"]);
    assert.ok(g.restoreId, "a backup with those keys is offered");
    // A key saved meanwhile must not hide the loss.
    const w = await store.writeEnvKey("OPENROUTER_API_KEY", OR_KEY, "test");
    assert.ok(w.ok);
    assert.equal(store.envGuard().state, "lost");
    const list = store.listEnvBackups();
    const offer = list.find((b) => b.id === store.envGuard().restoreId);
    assert.ok(offer.restores.includes("ABLIT_KEY"));
    const r = await store.restoreEnvBackup(store.envGuard().restoreId);
    assert.ok(r.ok, r.error);
    assert.equal(store.envGuard().state, "ok");
    for (const k of ["ABLIT_KEY", "API_SERVER_KEY", "GEMINI_API_KEY", "TERMINAL_TIMEOUT"]) assert.ok(ef.envNames(readFileSync(envFile, "utf8")).includes(k));
    // The wiped file was kept too.
    const kept = readFileSync(join(home, "backups", "env", r.saved), "utf8");
    assert.ok(!ef.envNames(kept).includes("ABLIT_KEY"));
  });

  await test("accepting a removal stops the warning", async () => {
    const t = readFileSync(envFile, "utf8").replace(/^TERMINAL_TIMEOUT=.*\r\n/m, "");
    writeFileSync(envFile, t);
    assert.equal(store.envGuard().state, "lost");
    store.acceptEnvNames();
    assert.equal(store.envGuard().state, "ok");
  });

  await test("restore refuses an unknown or path-like id", async () => {
    assert.equal((await store.restoreEnvBackup("../../.env")).ok, false);
    assert.equal((await store.restoreEnvBackup("env.20990101-000000-000.nope")).ok, false);
  });

  await test("listEnvBackups never returns values", () => {
    const s = JSON.stringify(store.listEnvBackups(50));
    for (const k of [OR_KEY, ABL_KEY, GEM_KEY, "abc123"]) assert.ok(!s.includes(k));
  });

  // ---------------------------------------------------------------- catalog
  await test("providerInfo: OpenRouter signs in by browser; abliteration via key_env + host", () => {
    const or = cat.providerInfo({ provider: "openrouter", model: "x" });
    assert.deepEqual(or.methods, ["openrouter-pkce", "paste"]);
    assert.equal(or.envVar, "OPENROUTER_API_KEY");
    const ab = cat.providerInfo({ provider: "custom", model: "m", base_url: "https://api.abliteration.ai/v1", key_env: "ABLIT_KEY" });
    assert.equal(ab.envVar, "ABLIT_KEY");
    assert.equal(ab.format, "abliteration");
    assert.match(ab.billingUrl, /abliteration\.ai/);
    assert.deepEqual(cat.providerInfo({ provider: "nous", model: "m" }).methods, ["hermes-oauth"]);
    assert.ok(cat.providerInfo({ provider: "local", model: "q" }, { local: { base_url: "http://127.0.0.1:11434/v1" } }).local);
  });

  await test("statusLine shows the rate-limit reset time; mergeStatus keeps live verdicts", () => {
    const now = 1_800_000_000;
    const line = cat.statusLine({ status: "rate_limited", reset_at: now + 240, live: true }, now);
    assert.match(line, /Rate-limited · resets .* \(in 4 min\)/);
    assert.match(cat.statusLine({ status: "rate_limited", http: 503, live: true }, now), /overloaded/);
    const live = { index: 1, role: "fallback", provider: "openrouter", model: "m", status: "no_credits", checked_at: now, live: true };
    const stat = { ...live, status: "unchecked", live: false, checked_at: now + 5 };
    const id = cat.entryId(live);
    assert.equal(cat.mergeStatus({ [id]: live }, [stat])[id].status, "no_credits");
    const gone = { ...stat, status: "not_configured" };
    assert.equal(cat.mergeStatus({ [id]: live }, [gone])[id].status, "not_configured");
    assert.ok(cat.lowCredits({ status: "working", credits: { balance: -0.17 } }));
  });

  await test("summarizeAuth: a stored OpenRouter sign-in covers an empty .env key; env mirrors don't", () => {
    const auth = {
      providers: {
        nous: { access_token: "n".repeat(40), refresh_token: "r".repeat(30), expires_at: "2026-12-17T01:28:17+00:00" },
        "openai-codex": { tokens: { access_token: "t".repeat(40), refresh_token: "u".repeat(20) } },
        gone: { last_auth_error: "refused" },
      },
      credential_pool: {
        openrouter: [
          { label: "OPENROUTER_API_KEY", auth_type: "api_key", source: "env:OPENROUTER_API_KEY", last_status: "ok" },
          { label: "openrouter-oauth-2", auth_type: "api_key", source: "manual:openrouter_pkce", access_token: OR_KEY, last_status: null },
        ],
        anthropic: [{ label: "anthropic-oauth-1", auth_type: "oauth", source: "manual:hermes_pkce", access_token: "a".repeat(108), last_status: "ok" }],
        gemini: [{ label: "GEMINI_API_KEY", auth_type: "api_key", source: "env:GEMINI_API_KEY", access_token: GEM_KEY, last_status: "ok" }],
        xai: [{ label: "x", auth_type: "api_key", source: "manual", access_token: "xai-" + "q".repeat(60), last_status: "exhausted", last_error_code: 401 }],
      },
    };
    const s = cat.summarizeAuth(auth);
    assert.ok(s.openrouter.signedIn);
    assert.equal(s.openrouter.entries.length, 1, "the env mirror is not a sign-in");
    assert.equal(cat.signInLine(s.openrouter), `signed in through Hermes · ${ef.maskSecret(OR_KEY)}`);
    assert.ok(s.anthropic.signedIn);
    assert.equal(s.anthropic.entries[0].masked, null, "sign-in tokens get no prefix");
    assert.equal(s.gemini, undefined, "env-sourced entries stay with the .env rows");
    assert.ok(s.nous.signedIn && s.nous.entries[0].refreshable);
    assert.equal(s.nous.entries[0].expiresAt, Math.floor(Date.parse("2026-12-17T01:28:17+00:00") / 1000));
    assert.ok(s["openai-codex"].signedIn);
    assert.equal(s.gone, undefined);
    assert.equal(s.xai.signedIn, false, "a refused key is not a working sign-in");
    assert.equal(cat.signInLine(s.xai), null);
    assert.deepEqual(cat.summarizeAuth(null), {});
    assert.deepEqual(cat.summarizeAuth({ credential_pool: { openrouter: "junk" } }), {});
    const text = JSON.stringify(s);
    for (const secret of [OR_KEY, GEM_KEY, "a".repeat(108), "n".repeat(40), "t".repeat(40)]) assert.ok(!text.includes(secret), "no secret in the summary");
  });

  console.log(`\n${n} passed`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
