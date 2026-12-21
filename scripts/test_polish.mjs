// Tests for Polish (lib/polish). Run: node scripts/test_polish.mjs   (Node 22.6+)
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const at = (f) => import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "polish", f)).href);
const { cleanChanges, cleanStep, framed, size, POLISH_ID } = await at("types.ts");
const { contrast, distinct, rgba } = await at("measure.ts");
const { sampleSteps } = await at("sample.ts");
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

test("changes are cleaned, and ones that say nothing are dropped", () => {
  assert.deepEqual(cleanChanges([{ what: " Even  gaps ", from: 17, to: "16", why: "", at: ".row", x: 1 }, {}, null, "Icons drawn"]), [{ what: "Even gaps", from: "17", to: "16", at: ".row" }, { what: "Icons drawn" }]);
  assert.deepEqual(cleanChanges("nope"), []);
});
test("a step needs a name and real HTML", () => {
  assert.throws(() => cleanStep({ name: "Spacing", html: "just words" }), /HTML/);
  assert.throws(() => cleanStep({ html: "<p>x</p>" }), /name/);
  assert.throws(() => cleanStep({ name: "Big", html: "<p>" + "x".repeat(3 << 20) }), /2 MB/);
});
test("the policy comes before anything in the page, and the page can't replace it", () => {
  const f = framed('<META http-equiv="refresh" content="0;url=https://x.test"><base href="https://x.test"><p>hi</p>');
  assert.ok(f.indexOf("default-src 'none'") < f.indexOf("<p>"));
  assert.ok(!/refresh|<base/i.test(f));
});
test("sizes stay in range, ids can't leave the folder", () => {
  assert.equal(size("99999", 320, 2560, 1280), 2560);
  assert.equal(size("x", 320, 2560, 1280), 1280);
  for (const bad of ["../maps", "p", "pABC12345678", "deleted"]) assert.ok(!POLISH_ID.test(bad));
});
test("contrast and colour counting", () => {
  assert.equal(Math.round(contrast(rgba("rgb(0, 0, 0)"), rgba("rgb(255, 255, 255)"))), 21);
  assert.equal(distinct(["rgb(17,17,17)", "rgb(18,18,18)", "rgb(200,0,0)"].map(rgba)), 2);
  assert.equal(rgba("transparent"), null);
});
test("the example has six steps, and no figure changes on the way", () => {
  const s = sampleSteps();
  assert.equal(s.length, 7);
  for (const x of s) { cleanStep(x); for (const v of ["185", "$6,475", ">23<"]) assert.ok(x.html.includes(v), `${x.name} lost ${v}`); }
});
console.log(`${n} tests passed`);
