// Tests for the Chat composer's writing check (lib/autocorrect/checker.ts, diff.ts, engine.ts).
// Run: node scripts/test_writing_check.mjs   (Node 22.6+; strips the TypeScript types itself)
//
// Node can't resolve the extensionless imports Next uses, so the three files are
// copied to a temp folder with ".ts" added to their relative imports.

import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "wc-test-"));
for (const f of ["engine", "checker", "diff"]) {
  const src = readFileSync(join(root, "lib/autocorrect", `${f}.ts`), "utf8").replace(/from "\.\/(\w+)"/g, 'from "./$1.ts"');
  writeFileSync(join(dir, `${f}.ts`), src);
}
const engine = await import(pathToFileURL(join(dir, "engine.ts")).href);
const { findIssues, applyFixes } = await import(pathToFileURL(join(dir, "checker.ts")).href);
const { diffWords, joinDiff, changedShare } = await import(pathToFileURL(join(dir, "diff.ts")).href);
const dict = engine.buildDict(readFileSync(join(root, "public/autocorrect/words-en.txt"), "utf8"));
const opts = { learned: new Set(), agentName: "Celeste" };
const issues = (t, o = {}) => findIssues(t, dict, { ...opts, ...o });
const brief = (t, o) => issues(t, o).map((i) => `${i.rule}:${i.text}->${i.fixes[0] ?? "?"}`);

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

test("spelling with suggestions", () => {
  const r = issues("I want to recieve the pakage today.");
  assert.deepEqual(r.map((i) => i.text), ["recieve", "pakage"]);
  assert.equal(r[0].fixes[0], "receive");
  assert.equal(r[1].fixes[0], "package");
  assert.ok(r.every((i) => i.kind === "spelling" && i.reason));
});
test("names, acronyms, code, links and learned words are left alone", () => {
  assert.deepEqual(brief("Tell Dejerion the NASA repo at https://github.com/foo/bar is `fooo` now."), []);
  assert.deepEqual(brief("The zorbly thing works.", { learned: new Set(["zorbly"]) }), []);
  assert.deepEqual(brief("Run C:\\Users\\x\\thingg.py please."), []);
});
test("the word being typed isn't flagged until it's finished", () => {
  const t = "Is the statsu";
  assert.deepEqual(brief(t, { caret: t.length }), []);
  assert.deepEqual(brief(`${t} `, { caret: t.length + 1 }), ["spelling:statsu->status"]);
});
test("grammar rules", () => {
  assert.deepEqual(brief("This is the the plan."), ["repeat:the the->the"]);
  assert.deepEqual(brief("It was a apple and an car."), ["a-an:a->an", "a-an:an->a"]);
  assert.deepEqual(brief("It's a hour away, an honest man, a university, an FBI agent, a URL."), ["a-an:a->an"]);
  assert.deepEqual(brief("I could of done it."), ["of-have:of->have"]);
  assert.deepEqual(brief("This is better then that."), ["then-than:then->than"]);
  assert.deepEqual(brief("That is to much. I talked to many people."), ["to-too:to->too"]);
  assert.deepEqual(brief("Thanks, your welcome."), ["your-youre:your->you're"]);
  assert.deepEqual(brief("I think its a bug. The app lets you edit."), ["its-its:its->it's"]);
  assert.deepEqual(brief("Lets go now."), ["lets:Lets->Let's"]);
  assert.deepEqual(brief("Done , thanks."), ["space-before: ,->,"]);
  assert.deepEqual(brief("Yes,please do it."), ["space-after:,->, "]);
  assert.deepEqual(brief("It is 1,000 dollars."), []);
});
test("sentence capitals, but not for an all-lowercase message", () => {
  assert.deepEqual(brief("It works. the next one fails."), ["capital:the->The"]);
  assert.deepEqual(brief("ok sounds good. thanks"), []);
  assert.deepEqual(brief("See e.g. the docs. Then go."), []);
});
test("clarity: wordy phrases, fillers and double spaces", () => {
  assert.deepEqual(brief("We did it in order to win."), ["wordy:in order to->to"]);
  assert.deepEqual(brief("So um, let's go"), ["filler:um, ->"]);
  assert.equal(applyFixes("So um, let's go", issues("So um, let's go")), "So let's go");
  assert.deepEqual(brief("Two  spaces."), ["double-space:  -> "]);
});
test("ignored issues and turned-off rules disappear", () => {
  assert.deepEqual(brief("I could of done it.", { ignored: new Set(["of-have:of"]) }), []);
  assert.deepEqual(brief("This is the the plan.", { offRules: new Set(["repeat"]) }), []);
});
test("apply all fixes everything with a fix", () => {
  const t = "Teh plan is to recieve a apple , then lets go.";
  assert.equal(applyFixes(t, issues(t)), "The plan is to receive an apple, then let's go.");
});
test("i and missing apostrophes are grammar fixes", () => {
  assert.deepEqual(brief("i dont know"), ["cap-i:i->I", "apostrophe:dont->don't"]);
});
test("diff: garbled transcript vs cleaned", () => {
  const heard = "lets word on your auto correct and take separation from grammarly";
  const clean = "Let's work on your autocorrect and take inspiration from Grammarly";
  const d = diffWords(heard, clean);
  assert.equal(joinDiff(d), clean);
  assert.equal(joinDiff(d, new Set(d.map((_, i) => i))), heard);
  const changes = d.filter((c) => c.kind === "change");
  assert.ok(changes.some((c) => c.from.trim() === "word" && c.to.trim() === "work"));
  assert.ok(changes.some((c) => c.from.trim() === "separation" && c.to.trim() === "inspiration"));
  assert.ok(changedShare(d) < 0.6);
  // Reverting one change only.
  const i = d.findIndex((c) => c.kind === "change" && c.from.trim() === "word");
  assert.ok(joinDiff(d, new Set([i])).includes("word on"));
});
test("diff: rewriting everything counts as a big change", () => {
  assert.ok(changedShare(diffWords("send the report to mike", "Please email Michael the quarterly summary")) > 0.6);
});

rmSync(dir, { recursive: true, force: true });
console.log(`\n${n} passed`);
