#!/usr/bin/env node
// Read and edit the maps in Dark Horse from a terminal. The assistant uses this from chat;
// an open map page shows each edit within a few seconds.
//
//   node scripts/maps.mjs business                 the map as an outline, with card ids
//   node scripts/maps.mjs business --json          the whole map as JSON
//   node scripts/maps.mjs business edit file.json  apply edits: a JSON list of ops ("-" reads stdin)
//   node scripts/maps.mjs business undo            take back the last edit
//   node scripts/maps.mjs ideas …                  the same for the Idea Map
//
// Edits go through the running Console (--port, else AGENTIC_OS_PORT, else config.json, else 18443).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = join(homedir(), ".hermes", "agentic-os");
const args = process.argv.slice(2);
const at = args.indexOf("--port");
const given = at >= 0 ? args.splice(at, 2)[1] : undefined;
const [kind = "business", action, source] = args;
const fail = (msg) => { console.error(msg); process.exit(1); };
let port = given ?? process.env.AGENTIC_OS_PORT;
if (!port) { try { port = JSON.parse(readFileSync(process.env.AGENTIC_OS_CONFIG ?? join(home, "config.json"), "utf8")).port; } catch { /* default below */ } }
let token;
try { token = readFileSync(process.env.AGENTIC_OS_TOKEN_PATH ?? join(home, "token"), "utf8").trim(); } catch { fail("Dark Horse hasn't been started on this computer yet."); }
const base = `http://127.0.0.1:${port || 18443}/api/maps/${encodeURIComponent(kind)}`;

async function call(url, body) {
  let r;
  try {
    r = await fetch(url, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  } catch { fail("Dark Horse isn't running, so the map can't be reached."); }
  const text = await r.text();
  if (!r.ok) { let m = text; try { m = JSON.parse(text).error; } catch { /* plain */ } fail(r.status === 404 && m.startsWith("<") ? "This version of Dark Horse has no maps yet." : m); }
  return text;
}

if (!action) console.log(await call(`${base}?as=outline`));
else if (action === "--json") console.log(JSON.stringify(JSON.parse(await call(base)).map, null, 1));
else if (action === "undo") { await call(base, { undo: true }); console.log("Undone. The map now reads:\n"); console.log(await call(`${base}?as=outline`)); }
else if (action === "edit") {
  if (!source) fail("Give a JSON file of edits, or - to read them from stdin.");
  let ops;
  try { ops = JSON.parse(readFileSync(source === "-" ? 0 : source, "utf8").replace(/^\uFEFF/, "")); } catch (e) { fail(`Couldn't read the edits as JSON: ${e.message}`); }
  if (!Array.isArray(ops)) ops = ops.ops ?? [ops];
  await call(base, { ops });
  console.log(`Saved ${ops.length} edit${ops.length === 1 ? "" : "s"}. The map now reads:\n`);
  console.log(await call(`${base}?as=outline`));
} else fail(`Unknown action "${action}". Use --json, edit or undo.`);
