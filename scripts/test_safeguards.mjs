// Tests for the settings guard (lib/config-guard.ts) and the model error wording (lib/model-health.ts).
// Run: node scripts/test_safeguards.mjs   (Node 22.6+; strips the TypeScript types itself)
// Runs in a throwaway Hermes home inside a temp folder. The real one is never touched.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(root, ".tmp-safeguards-")); // in the repo, so gray-matter resolves
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };
try {
  const home = join(dir, "hermes");
  const backups = join(dir, "backups");
  mkdirSync(home);
  Object.assign(process.env, {
    USERPROFILE: dir, HOME: dir, HERMES_HOME: home, HERMES_PROFILE: "default",
    AGENTIC_OS_CONFIG: join(dir, "config.json"), AGENTIC_OS_CONFIG_BACKUPS_DIR: backups,
  });
  for (const k of ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "ABLIT_KEY"]) delete process.env[k];
  for (const f of ["config", "hermes-profile", "config-guard", "fallback-tiers", "model-health"]) {
    writeFileSync(join(dir, `${f}.ts`), readFileSync(join(root, "lib", `${f}.ts`), "utf8").replace(/from "\.\/([\w-]+)"/g, 'from "./$1.ts"'));
  }
  const guard = await import(pathToFileURL(join(dir, "config-guard.ts")).href);
  const health = await import(pathToFileURL(join(dir, "model-health.ts")).href);

  const live = join(home, "config.yaml");
  const write = (s) => writeFileSync(live, s);
  const kept = () => readdirSync(join(backups, "default")).filter((f) => /^config\.yaml\.\d+$/.test(f)).length;
  const FULL = `model:
  default: claude-opus-5-5
  provider: anthropic
model_aliases:
  opus:
    provider: anthropic
    model: claude-opus-5-5
providers:
  local:
    base_url: http://127.0.0.1:11434/v1
fallback_providers:
  - provider: openrouter
    model: anthropic/claude-sonnet-5.5
  - provider: nous
    model: z-ai/glm
mcp_servers:
  a:
    command: x
voice:
  auto_tts: true
memory:
  on: true
stt:
  on: true
cron:
  on: true
`;
  // What was left after the assistant rewrote its own file on Dec 12.
  const GUTTED = "model:\n  default: qwen\n  provider: custom:local\nproviders:\n  local:\n    base_url: http://127.0.0.1:11434/v1\ntts:\n  provider: edge\n";

  test("a healthy file is copied once, and again only when it changes", () => {
    write(FULL);
    assert.equal(guard.checkConfig().state, "ok");
    guard.checkConfig();
    assert.equal(kept(), 1);
    write(FULL.replace("claude-opus-5-5\n  provider: anthropic\nmodel_aliases", "claude-sonnet-5-5\n  provider: anthropic\nmodel_aliases"));
    assert.equal(guard.checkConfig().state, "ok");
    assert.equal(kept(), 2);
  });
  test("the Dec 12 overwrite is caught, named and never kept as good", () => {
    write(GUTTED);
    const r = guard.checkConfig();
    assert.equal(r.state, "damaged");
    assert.deepEqual(r.missing.slice(0, 3), ["model_aliases", "fallback_providers", "mcp_servers"]);
    assert.match(r.summary, /model aliases/);
    assert.equal(kept(), 2);
  });
  test("restore puts the last good file back and keeps the one it replaced", () => {
    const r = guard.restoreConfig();
    assert.equal(r.ok, true);
    assert.equal(readFileSync(r.saved, "utf8"), GUTTED);
    assert.match(readFileSync(live, "utf8"), /claude-sonnet-5-5[\s\S]*mcp_servers/);
    assert.equal(guard.restoreConfig().ok, false); // nothing to restore now
  });
  test("an empty, broken or deleted file is damage, and can be restored", () => {
    for (const bad of ["", "model: [unclosed\n  x: : y\n", null]) {
      if (bad === null) rmSync(live); else write(bad);
      assert.equal(guard.checkConfig().state, "damaged");
      assert.equal(guard.acceptConfig().ok, false);
      assert.equal(guard.restoreConfig().ok, true);
    }
  });
  test("one small section removed is fine; emptying model_aliases is not", () => {
    write(FULL.replace("stt:\n  on: true\n", ""));
    assert.equal(guard.checkConfig().state, "ok");
    write(FULL.replace(/model_aliases:[\s\S]*?providers:/, "model_aliases: {}\nproviders:"));
    assert.deepEqual(guard.checkConfig().missing, ["model_aliases"]);
  });
  test("a change made on purpose can be kept", () => {
    assert.equal(guard.acceptConfig().ok, true);
    assert.equal(guard.checkConfig().state, "ok");
  });
  test("only the newest copies are kept", () => {
    for (let i = 0; i < guard.KEEP + 5; i++) { write(`${FULL}# ${"x".repeat(i)}\n`); guard.checkConfig(); }
    assert.equal(kept(), guard.KEEP);
  });

  const auth = (a) => writeFileSync(join(home, "auth.json"), JSON.stringify(a));
  const good = { auth_type: "oauth", access_token: "t", refresh_token: "r" };
  write(FULL);
  test("a missing Claude sign-in gives the sign-in command, not an API key to add", () => {
    auth({ credential_pool: { anthropic: [] }, providers: {} });
    const h = health.modelHealth();
    assert.equal(h.providers[0].state, "down");
    assert.match(h.summary, /Not signed in to Claude/);
    assert.match(h.fix, /hermes auth add anthropic/);
  });
  test("a dead sign-in is still reported days later", () => {
    auth({ credential_pool: { anthropic: [{ ...good, last_status: "dead", last_status_at: Date.now() / 1000 - 3 * 86400 }] } });
    assert.match(health.modelHealth().summary, /Claude sign-in expired/);
  });
  test("a working sign-in is ok, and each broken backup is named", () => {
    auth({ credential_pool: { anthropic: [good] }, providers: { nous: { last_auth_error: {} } } });
    const h = health.modelHealth();
    assert.equal(h.state, "ok");
    assert.match(h.providers[1].reason, /No key for openrouter/);
    assert.match(h.providers[2].reason, /Nous sign-in expired/);
  });
  test("a failed fallback check shows, but doesn't replace a more exact fix", () => {
    const e = (provider, model) => ({ provider, model, tier: "reserve", status: "live_auth", ready: false });
    mkdirSync(join(dir, ".hermes", "agentic-os"), { recursive: true });
    const f = join(dir, ".hermes", "agentic-os", "fallback-status.json");
    writeFileSync(f, JSON.stringify({ checked_at: Date.now() / 1000, live: true, entries: [e("openrouter", "anthropic/claude-sonnet-5.5"), e("nous", "z-ai/glm")] }));
    auth({ credential_pool: { anthropic: [good], openrouter: [{ last_status: "ok" }] }, providers: { nous: { last_auth_error: {} } } });
    const h = health.modelHealth();
    assert.match(h.providers[1].reason, /openrouter rejected its sign-in or key/);
    assert.match(h.providers[2].reason, /Nous sign-in expired/);
    rmSync(f);
  });
  test("error messages name the real cause", () => {
    const say = (s) => health.explainModelError(s).summary;
    assert.match(say("No Anthropic credentials found. Run 'hermes auth add anthropic' to sign in"), /Not signed in to Claude/);
    assert.match(say("HTTP 401: API key expired. provider=openrouter"), /API key expired \(openrouter\)/);
    assert.match(say("HTTP 402: Billing account is not in good standing"), /out of credits/);
    assert.match(say("HTTP 400 invalid_grant (Refresh token expired) provider=anthropic"), /Claude sign-in expired/);
    assert.match(say("HTTP 429 too many requests"), /rate limiting/);
  });
  test("a rate-limited backup doesn't hide that the main model isn't signed in", () => {
    assert.match(health.modelErrorMessage("HTTP 429 rate limit"), /^The model provider is rate limiting/);
    auth({ credential_pool: { anthropic: [] } });
    assert.match(health.modelErrorMessage("HTTP 429 rate limit"), /^Not signed in to Claude\. The backup models couldn't answer either\./);
  });
  console.log(`${n} passed`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
