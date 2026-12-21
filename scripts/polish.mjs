#!/usr/bin/env node
// Work on a polish in Dark Horse from a terminal. The assistant uses this from chat;
// an open Polish page shows each step within a few seconds.
//
//   node scripts/polish.mjs rules                                    the design rules and how to work
//   node scripts/polish.mjs list
//   node scripts/polish.mjs show <id>                                steps, changes and file paths
//   node scripts/polish.mjs new --title T (--html f | --image f | --url u) [--note N] [--size 1280x800]
//   node scripts/polish.mjs step <id> <file.html> --name N [--changes file.json] [--at n] [--size WxH]
//
// Goes through the running Console (--port, else AGENTIC_OS_PORT, else config.json, else 18443).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const home = join(homedir(), ".hermes", "agentic-os");
const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length;) { if (args[i].startsWith("--")) { opt[args[i].slice(2)] = args[i + 1]; args.splice(i, 2); } else i++; }
const [action, id, source] = args;
const fail = (msg) => { console.error(msg); process.exit(1); };
const read = (f, enc) => { try { return readFileSync(f, enc); } catch { return fail(`Couldn't read ${f}.`); } };
const text = (f) => read(f, "utf8").replace(/^\uFEFF/, "");
const [width, height] = (opt.size ?? "").split("x").map((n) => Number(n) || undefined);

if (action === "rules") {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const cmd = `node "${join(root, "scripts", "polish.mjs").replace(/\\/g, "/")}"`;
  console.log(text(join(root, "hermes", "skills", "cpo", "screen-polish.md")).replace(/^---[\s\S]*?\n---\s*/, "").replaceAll('node "{{AGENTIC_OS_DIR}}/scripts/polish.mjs"', cmd));
  process.exit(0);
}

let port = opt.port ?? process.env.AGENTIC_OS_PORT;
if (!port) { try { port = JSON.parse(readFileSync(process.env.AGENTIC_OS_CONFIG ?? join(home, "config.json"), "utf8")).port; } catch { /* default below */ } }
let token;
try { token = readFileSync(process.env.AGENTIC_OS_TOKEN_PATH ?? join(home, "token"), "utf8").trim(); } catch { fail("Dark Horse hasn't been started on this computer yet."); }
const base = `http://127.0.0.1:${port || 18443}/api/polish`;

async function call(url, body, type = "application/json") {
  let r;
  try { r = await fetch(url, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": type }, body }); } catch { fail("Dark Horse isn't running, so Polish can't be reached."); }
  const t = await r.text();
  if (!r.ok) { let m = t; try { m = JSON.parse(t).error; } catch { /* plain */ } fail(m.startsWith("<") ? "This version of Dark Horse has no Polish page yet." : m); }
  return t;
}
const show = async (i) => console.log(await call(`${base}/${encodeURIComponent(i)}?as=outline`));

if (!action || action === "list") for (const p of JSON.parse(await call(base)).polishes) console.log(`${p.id}  ${p.title}  (${Math.max(0, p.steps.length - 1)} steps)`);
else if (action === "show" && id) await show(id);
else if (action === "new") {
  let out;
  if (opt.image) out = await call(`${base}?${new URLSearchParams(Object.entries({ title: opt.title, note: opt.note, width, height }).filter(([, v]) => v !== undefined))}`, read(opt.image), "application/octet-stream");
  else out = await call(base, JSON.stringify({ title: opt.title, note: opt.note, url: opt.url, html: opt.html && text(opt.html), width, height }));
  await show(JSON.parse(out).polish.id);
} else if (action === "step" && id && source) {
  let changes = [];
  if (opt.changes) { try { changes = JSON.parse(text(opt.changes)); } catch (e) { fail(`Couldn't read the changes as JSON: ${e.message}`); } }
  await call(`${base}/${encodeURIComponent(id)}`, JSON.stringify({ step: { name: opt.name, changes, html: text(source) }, at: opt.at === undefined ? undefined : Number(opt.at) }));
  if (width || height) await call(`${base}/${encodeURIComponent(id)}`, JSON.stringify({ width, height }));
  await show(id);
} else fail("Use rules, list, show <id>, new, or step <id> <file.html> --name <name>.");
