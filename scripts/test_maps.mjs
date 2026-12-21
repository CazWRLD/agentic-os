// Tests for the maps' edits and layout (lib/maps/business.ts, ideas.ts, idea-layout.ts).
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
const load = (f) => import(pathToFileURL(join(root, "lib", "maps", f)).href);
const { applyIdeas, homePath, ideasOutline, pathOf, readIdeas, starterIdeas } = await load("ideas.ts");
const { layoutIdeas } = await load("idea-layout.ts");
const im = () => applyIdeas({ format: "darkhorse.ideas/1", rev: 1, updated: 0, nodes: [] }, [
  { op: "add", id: "i_pur", level: "purpose", name: "P" }, { op: "add", id: "i_are", in: ["i_pur"], name: "A" },
  { op: "add", id: "i_te1", in: ["i_are"], name: "T1" }, { op: "add", id: "i_te2", in: ["i_are"], name: "T2" },
  { op: "add", id: "i_one", in: ["i_te1", "i_te2"], name: "both" }, { op: "add", id: "i_lnk", url: "https://www.example.com/a" },
]);
test("ideas: levels follow the parent, loose items wait unsorted, bad ones are refused", () => {
  const m = im();
  assert.deepEqual(m.nodes.map((x) => x.level), ["purpose", "area", "technique", "technique", "item", "item"]);
  assert.match(ideasOutline(m), /UNSORTED\n  - example.com \[i_lnk\]/);
  assert.throws(() => applyIdeas(m, [{ op: "update", id: "i_lnk", in: ["i_are"] }]), /An item sits under a technique/);
  assert.throws(() => applyIdeas(m, [{ op: "add", url: "javascript:alert(1)" }]), /web address/);
  assert.throws(() => applyIdeas(m, [{ op: "add", image: "../../token.png", name: "x" }]), /dropping the file/);
  assert.deepEqual(readIdeas(JSON.parse(JSON.stringify(m))), m);
});
test("ideas: a path lights every way up, and the card shows the home one", () => {
  const { up, down } = pathOf(im(), "i_one");
  assert.deepEqual([...up].sort(), ["i_are", "i_one", "i_pur", "i_te1", "i_te2"]);
  assert.deepEqual([...down], ["i_one"]);
  assert.deepEqual(homePath(im(), "i_one").map((x) => x.name), ["P", "A", "T1", "both"]);
});
test("ideas: deleting a branch keeps its items, unsorted", () => {
  assert.deepEqual(applyIdeas(im(), [{ op: "delete", id: "i_pur" }]).nodes.map((x) => [x.id, x.in.length]), [["i_one", 0], ["i_lnk", 0]]);
});
test("ideas: both layouts place every card, and no two items overlap", () => {
  const seed = starterIdeas();
  const techs = seed.nodes.filter((x) => x.level === "technique");
  const m = applyIdeas(seed, Array.from({ length: 90 }, (_, i) => ({ op: "add", name: `n${i}`, ...(i % 9 ? { in: [techs[(i * i) % techs.length].id] } : {}) })));
  for (const shape of ["ring", "tree"]) {
    const l = layoutIdeas(m, shape);
    assert.equal(l.spots.size, m.nodes.length);
    const items = m.nodes.filter((x) => x.level === "item").map((x) => l.spots.get(x.id));
    for (const [i, a] of items.entries()) for (const b of items.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 96, `${shape}: items overlap (${Math.hypot(a.x - b.x, a.y - b.y)})`);
    for (const s of l.spots.values()) assert.ok(s.x > 0 && s.y > 0 && s.x < l.width && s.y < l.height);
  }
});
console.log(`${n} tests passed`);
