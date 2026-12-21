// Tests for the work checklist's pure part (lib/chat-steps.ts).
// Run: node scripts/test_checklist.mjs   (Node 22.6+; strips the TypeScript types itself)
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { checklistFrom, hasWholePlan, stepTitle } = await import(pathToFileURL(join(root, "lib", "chat-steps.ts")).href);
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };
const step = (tool, input, o = {}) => ({ tool, input, status: "done", started: 1, ended: 2, ...o });
const plan = (...st) => step("todo_list", "planning", { output: JSON.stringify({ todos: st.map((status, i) => ({ id: String(i + 1), content: `Item ${i + 1}`, status })) }) });

test("a plan's items are the lines, each holding its own calls", () => {
  const { rows, planned } = checklistFrom([step("read_file", "a.ts"), plan("in_progress", "pending"), step("terminal", "ls"), plan("completed", "in_progress"), step("patch", "b.ts")], true);
  assert.equal(planned, true);
  assert.deepEqual(rows.map((r) => [r.label, r.state, r.steps.length]), [["Get ready", "done", 1], ["Item 1", "done", 1], ["Item 2", "running", 1]]);
});
test("an item left open when the reply ended isn't ticked", () => {
  assert.deepEqual(checklistFrom([plan("completed", "in_progress", "pending")], false).rows.map((r) => r.state), ["done", "pending", "pending"]);
});
test("no plan: calls of one kind share a line, and commands never show", () => {
  const { rows, planned } = checklistFrom([step("tool_search", ""), step("terminal", "rm -rf secret-dir"), step("terminal", "curl x"), step("read_file", "chat-app.tsx L55-114"), step("execute_code", "print(1)", { status: "running", ended: undefined })], true);
  assert.equal(planned, false);
  assert.deepEqual(rows.map((r) => [r.label, r.state]), [["Ran 2 commands", "done"], ["Read chat-app.tsx", "done"], ["Running some code", "running"]]);
});
test("a plan that arrived empty or cut off falls back to the calls", () => {
  assert.equal(checklistFrom([step("todo_list", "planning 4 task(s)"), step("terminal", "ls")], false).rows[0].label, "Ran a command");
  assert.equal(hasWholePlan(""), false);
  assert.equal(hasWholePlan('{"todos": [{"id": "1", "cont...'), false);
  assert.equal(hasWholePlan('{"todos": []}'), true);
});
test("failures show, and nothing to do shows nothing", () => {
  assert.equal(checklistFrom([step("terminal", "x", { error: true })], false).rows[0].state, "failed");
  assert.equal(checklistFrom([], true), null);
});
test("names the file, site or search", () => {
  assert.equal(stepTitle(step("patch", "C:\\a\\b\\chat-app.tsx")), "Edited chat-app.tsx");
  assert.equal(stepTitle(step("web_extract", "https://www.example.com/x")), "Read a page on example.com");
  assert.equal(stepTitle(step("web_search", "weather", { status: "running" })), "Searching the web for “weather”");
});
console.log(`${n} tests passed`);
