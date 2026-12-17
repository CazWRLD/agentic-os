// Tests for Steer's pure logic (lib/steer/core.ts) and the /api/steer route's offline paths.
// Run: node scripts/test_steer.mjs   (Node 22.6+; strips the TypeScript types itself)

import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "steer-test-"));
writeFileSync(join(dir, "core.ts"), readFileSync(join(root, "lib/steer/core.ts"), "utf8"));
const S = await import(pathToFileURL(join(dir, "core.ts")).href);

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const W = (t) => S.wordsOf(t);
const story = "Mara had locked the kitchen an hour ago. Now the alarm went off, but it was not the one on her phone. She lay still and";

await test("words, firstWords and sentences", () => {
  assert.equal(S.countWords(story), 26);
  assert.equal(S.firstWords(story, 3), "Mara had locked");
  assert.equal(S.firstWords("a  b\n\nc d", 3), "a  b\n\nc");
  assert.equal(S.firstWords(story, 0), "");
  assert.equal(S.firstWords(story, 999), story);
  const s = S.sentencesOf(W(story));
  assert.deepEqual(s, [[0, 7], [8, 21], [22, 25]]);
  assert.ok(S.endsSentence('home."') && S.endsSentence("why?") && !S.endsSentence("Mr"));
});

await test("model lines map back onto the text as boxes", () => {
  const words = W(story);
  const b1 = S.boxFromLine("locked the [kitchen] an hour ago", words);
  assert.deepEqual(b1, { keyword: 4, before: 2, after: 3 });
  assert.deepEqual(S.leadOf(words, b1), { before: "locked the ", keyword: "kitchen", after: " an hour ago." });
  // list bullets, curly quotes and case don't matter
  assert.deepEqual(S.boxFromLine("1. it was [NOT] the one", words), { keyword: 16, before: 2, after: 2 });
  // a paraphrase falls back to the bracketed keyword alone
  assert.deepEqual(S.boxFromLine("the [alarm] rang loudly", words), { keyword: 10, before: 0, after: 0 });
  assert.equal(S.boxFromLine("nothing [here] matches", words), null);
  assert.equal(S.boxFromLine("   ", words), null);
});

await test("a selection becomes a box keyed on its longest word", () => {
  const words = W(story);
  assert.deepEqual(S.boxFromRange(words, 2, 4), { keyword: 4, before: 2, after: 0 }); // "kitchen" beats "locked"
  assert.deepEqual(S.boxFromRange(words, 4, 2), { keyword: 4, before: 2, after: 0 }); // backwards selection
  assert.equal(S.boxFromRange([], 0, 0), null);
  assert.ok(S.sameBox({ keyword: 1, before: 0, after: 2 }, { keyword: 1, before: 0, after: 2 }));
});

await test("graded control words and strength levels", () => {
  const tension = { name: "tension", kind: "scale", low: "relaxed", high: "strained" };
  assert.equal(S.valueOf({ dimension: tension, position: 0.05 }), "very relaxed");
  assert.equal(S.valueOf({ dimension: tension, position: 0.5 }), "midway between relaxed and strained");
  assert.equal(S.valueOf({ dimension: tension, position: 0.95 }), "very strained");
  const tone = { name: "tone", kind: "choice", options: ["wry", "tender", "somber", "wondrous"] };
  assert.equal(S.valueOf({ dimension: tone, position: S.positionOfOption(4, 1) }), "tender");
  assert.equal(S.valueOf({ dimension: tone, position: 1 }), "wondrous");
  assert.equal(S.strengthLevelOf(0.1), "slight");
  assert.equal(S.strengthLevelOf(0.5), "moderate");
  assert.equal(S.strengthLevelOf(0.9), "strong");
  assert.equal(S.controlLine({ dimension: tone, position: 0.3, strength: 0.2 }), "tone: tender (options: wry, tender, somber, wondrous) (slight)");
});

await test("steered prompt uses KEY PHRASES / CONTROLS / STORY SO FAR and leaves empty blocks out", () => {
  const plain = S.continuationRequest(story, [], []);
  assert.equal(plain.system, S.STORY_SYSTEM);
  assert.equal(plain.user, story);
  const lead = { before: "not the one on her ", keyword: "phone", after: "" };
  const ctl = { dimension: { name: "tension", kind: "scale", low: "relaxed", high: "strained" }, position: 1, strength: 1 };
  const r = S.continuationRequest(story, [lead], [ctl]);
  assert.equal(r.system, S.STEERED_SYSTEM);
  assert.equal(r.user, `KEY PHRASES\nnot the one on her [phone]\n\nCONTROLS\ntension: very strained (strong)\n\nSTORY SO FAR\n${story}`);
  assert.ok(!S.continuationRequest(story, [], [ctl]).user.includes("KEY PHRASES"));
  const long = "word ".repeat(5000);
  assert.ok(S.tailOf(long).length <= 12001 && S.tailOf(long).startsWith("…word"));
});

await test("dimension menu lines parse, fill characters, and back-fill from the catalog", () => {
  const free = S.freeAxes(["tone"]);
  assert.ok(!free.some((d) => d.name === "tone"));
  assert.deepEqual(S.dimensionFromLine("tension: relaxed | strained", free), { name: "tension", kind: "scale", low: "relaxed", high: "strained" });
  assert.deepEqual(S.dimensionFromLine("- focus: Mara | her brother (younger) | narrator", free), { name: "focus", kind: "choice", options: ["Mara", "her brother", "narrator"] });
  assert.equal(S.dimensionFromLine("focus: <characters> | narrator", free), null);
  assert.equal(S.dimensionFromLine("tension: a | b | c", free), null);
  assert.equal(S.dimensionFromLine("tone: wry | tender", free), null); // taken
  assert.equal(S.dimensionFromLine("vibes: good | bad", free), null);
  const menu = S.completeMenu([S.dimensionFromLine("pace: compressed | expanded", free)], free);
  assert.equal(menu.length, 5);
  assert.equal(menu[0].name, "pace");
  assert.ok(!menu.some((d) => d.name === "focus")); // generic fill never adds an empty focus
  assert.equal(new Set(menu.map((d) => d.name)).size, 5);
  assert.ok(S.dimensionUserMessage(story, [], free, 3).endsWith("Pick 3."));
});

await test("realization replies parse defensively", () => {
  assert.deepEqual(S.parseRealizations('```json\n{"results":[{"control":1,"sentence":2,"confidence":0.91},{"control":2,"sentence":0,"confidence":0.2},{"control":9,"sentence":1,"confidence":1}]}\n```', 3, 2), [
    { control: 0, sentence: 1, confidence: 0.91 },
  ]);
  assert.deepEqual(S.parseRealizations("no json here", 3, 2), []);
  assert.deepEqual(S.parseRealizations('{"results":[{"control":1,"sentence":1,"confidence":7}]}', 1, 1), [{ control: 0, sentence: 0, confidence: 1 }]);
  assert.deepEqual(S.parseRealizations("{broken", 1, 1), []);
});

await test("echoed prefix words are trimmed from the stream and joined with one space", async () => {
  assert.equal(S.withoutEcho("the door was still", "still locked, and nobody came"), "locked, and nobody came");
  assert.equal(S.withoutEcho("the door was still", "The door was still locked."), "locked.");
  assert.equal(S.withoutEcho("the door was still", "  locked tight"), "locked tight");
  async function* gen(parts) { for (const p of parts) yield p; }
  const run = async (prefix, parts) => { let out = ""; for await (const c of S.trimmedContinuation(prefix, gen(parts))) out += c; return out; };
  assert.equal(await run("the door was still", ["still", " locked,", " and nobody", " came to the", " door that", " night."]), " locked, and nobody came to the door that night.");
  assert.equal(await run("She lay still and", ["listened."]), " listened.");
  assert.equal(await run("He paused", [", then left."]), ", then left.");
  assert.equal(await run("", ["Once upon a time"]), "Once upon a time");
  let lines = []; for await (const l of S.linesOf(gen(["a\nb", "c\n", "d"]))) lines.push(l);
  assert.deepEqual(lines, ["a", "bc", "d"]);
});

await test("offline simulator writes capitalised sentences that carry the steering words", () => {
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const out = S.simulatedWords([{ before: "", keyword: "lighthouse", after: "" }], [], 400, rand);
  assert.equal(S.countWords(out), 400);
  assert.ok(/^[A-Z]/.test(out) && out.endsWith("."));
  assert.ok(out.toLowerCase().includes("lighthouse"));
  assert.ok(S.sentencesOf(S.wordsOf(out)).length > 5);
});

await test("route source: keys stay server-side and every op is token-gated", () => {
  const route = readFileSync(join(root, "app/api/steer/route.ts"), "utf8");
  const provider = readFileSync(join(root, "lib/steer/provider.ts"), "utf8");
  const page = readFileSync(join(root, "components/steer/steer-station.tsx"), "utf8");
  assert.equal((route.match(/validateToken\(req\)/g) || []).length, 2);
  assert.ok(provider.includes('replaceAll(r.key, "***")'));
  assert.ok(!/key:\s*r\.key|key\b.*providerInfo/.test(provider.slice(provider.indexOf("export function providerInfo"))));
  assert.ok(!/API_KEY|apiKey/.test(page.replace(/keyNames|CEREBRAS_API_KEY|GROQ_API_KEY|OPENROUTER_API_KEY/g, "")));
});

rmSync(dir, { recursive: true, force: true });
console.log(`\n${n} tests passed`);
