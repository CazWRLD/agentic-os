// Tests for the Business Map's edits (lib/maps/business.ts).
// Run: node scripts/test_maps.mjs   (Node 22.6+; strips the TypeScript types itself)
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { applyBusiness, outline, readBusiness, starterBusiness, findCard } = await import(pathToFileURL(join(root, "lib", "maps", "business.ts")).href);
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };
const base = () => applyBusiness({ format: "darkhorse.business/1", rev: 1, updated: 0, company: { name: "Co", purpose: "" }, departments: [] }, [
  { op: "add", in: "company", id: "d_aaa", name: "Sales" }, { op: "add", in: "company", id: "d_bbb", name: "Finance" },
  { op: "add", in: "d_aaa", id: "s_one", name: "Pipeline", tools: "Gmail, Stripe, gmail" }, { op: "add", in: "d_aaa", id: "s_two", name: "Proposals" },
  { op: "add", in: "s_one", id: "p_one", name: "New lead", steps: ["Reply", "", " Ask "] },
]);

test("adding builds the tree, and lists are cleaned", () => {
  const m = base();
  assert.deepEqual(m.departments[0].systems[0].tools, ["Gmail", "Stripe"]);
  assert.deepEqual(m.departments[0].systems[0].procedures[0].steps, ["Reply", "Ask"]);
});
test("cards move between and within parents", () => {
  let m = applyBusiness(base(), [{ op: "move", id: "s_one", to: "d_bbb" }]);
  assert.deepEqual(m.departments.map((d) => d.systems.map((s) => s.id)), [["s_two"], ["s_one"]]);
  m = applyBusiness(base(), [{ op: "move", id: "s_one", index: 1 }, { op: "move", id: "d_bbb", index: 0 }]);
  assert.deepEqual(m.departments.map((d) => d.id), ["d_bbb", "d_aaa"]);
  assert.deepEqual(m.departments[1].systems.map((s) => s.id), ["s_two", "s_one"]);
});
test("one bad edit leaves the map as it was, and says which", () => {
  const m = base();
  assert.throws(() => applyBusiness(m, [{ op: "delete", id: "d_aaa" }, { op: "update", id: "d_bbb", tools: ["x"] }]), /Edit 2: A department has no tools/);
  assert.equal(m.departments.length, 2);
  assert.throws(() => applyBusiness(m, [{ op: "move", id: "p_one", to: "d_bbb" }]), /moves into a system/);
  assert.throws(() => applyBusiness(m, [{ op: "delete", id: "company" }]), /company card stays/);
  assert.throws(() => applyBusiness(m, [{ op: "add", in: "company", id: "d_aaa", name: "Again" }]), /already on the map/);
});
test("a name works as a reference only when it's the only one", () => {
  const m = applyBusiness(base(), [{ op: "add", in: "finance", name: "Pipeline" }]);
  assert.equal(findCard(m, "proposals").card.id, "s_two");
  assert.throws(() => findCard(m, "Pipeline"), /2 cards/);
});
test("a saved map reads back the same, and junk is refused", () => {
  const m = starterBusiness();
  assert.deepEqual(readBusiness(JSON.parse(JSON.stringify(m))), m);
  assert.equal(readBusiness({ hello: 1 }), null);
  assert.equal(m.departments.length, 8);
  assert.match(outline(m), /Legal & Compliance \[d_/);
});
console.log(`${n} tests passed`);
