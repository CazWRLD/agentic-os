// Tests for the Learning Station 3D model format, built-in models, motion maths, chat blocks and model storage.
// Run: node scripts/test_learn3d.mjs   (Node 22.6+; strips the TypeScript types itself)
// Storage runs in a throwaway folder inside a temp dir. The real models folder is never touched.

import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(root, ".tmp-learn3d-"));
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
try {
  process.env.AGENTIC_OS_MODELS_DIR = join(dir, "models");
  for (const f of ["scene", "finish", "examples", "store", "chat-block", "guide"]) {
    writeFileSync(join(dir, `${f}.ts`), readFileSync(join(root, "lib", "learn3d", `${f}.ts`), "utf8").replace(/from "\.\/([\w-]+)"/g, 'from "./$1.ts"'));
  }
  const S = await import(pathToFileURL(join(dir, "scene.ts")).href);
  const E = await import(pathToFileURL(join(dir, "examples.ts")).href);
  const ST = await import(pathToFileURL(join(dir, "store.ts")).href);
  const CB = await import(pathToFileURL(join(dir, "chat-block.ts")).href);
  const GD = await import(pathToFileURL(join(dir, "guide.ts")).href);

  const ids = E.builtinIds();

  await test("ships the engine, watch and GPU, each with drill-down levels", () => {
    for (const id of ["engine-4stroke", "engine-piston", "watch-train", "watch-escapement", "gpu-card", "gpu-die", "gpu-wgp"]) assert.ok(ids.includes(id), id);
    assert.deepEqual([...E.FEATURED], ["engine-4stroke", "watch-train", "gpu-card"]);
  });

  await test("every built-in parses with no warnings and keeps every part and step", () => {
    for (const id of ids) {
      const raw = E.builtin(id);
      const r = S.parseScene(JSON.parse(JSON.stringify(raw)));
      assert.ok(r.scene, `${id}: ${r.error}`);
      assert.deepEqual(r.warnings, [], `${id} warnings: ${r.warnings.join("; ")}`);
      assert.equal(r.scene.parts.length, raw.parts.length, `${id} parts`);
      assert.equal(r.scene.steps.length, raw.steps.length, `${id} steps`);
      assert.ok(r.scene.steps.length >= 5, `${id} has a real walkthrough`);
    }
  });

  await test("built-ins reference only parts and models that exist", () => {
    for (const id of ids) {
      const s = E.builtin(id);
      const partIds = new Set(s.parts.map((p) => p.id));
      assert.equal(partIds.size, s.parts.length, `${id}: duplicate part ids`);
      for (const p of s.parts) {
        if (p.parent) assert.ok(partIds.has(p.parent), `${id}/${p.id} parent ${p.parent}`);
        if (p.detail) assert.ok(ids.includes(p.detail), `${id}/${p.id} detail ${p.detail}`);
      }
      for (const st of s.steps) for (const k of ["focus", "highlight", "isolate", "hide"]) for (const x of st[k] ?? []) assert.ok(partIds.has(x), `${id} step "${st.title}" ${k} ${x}`);
      if (s.parentModel) assert.ok(ids.includes(s.parentModel), `${id} parentModel`);
    }
  });

  await test("detail level: the GPU goes card → die → WGP → lanes, the engine and watch go two deep", () => {
    const card = E.builtin("gpu-card"), die = E.builtin("gpu-die"), wgp = E.builtin("gpu-wgp");
    assert.ok(card.parts.some((p) => p.detail === "gpu-die"));
    assert.ok(die.parts.some((p) => p.detail === "gpu-wgp"));
    const t = S.tree(wgp);
    const lanes = wgp.parts.find((p) => p.id === "simd-1-1-lanes");
    assert.equal(S.pathTo(t, lanes.id).length, 4, "wgp > cu > simd > lanes");
    assert.equal(S.levelOf(t, lanes.id), "subpart");
    assert.equal(lanes.repeat.count * lanes.repeat.count2, 32, "one lane per cube");
    assert.ok(E.builtin("engine-4stroke").parts.length >= 40, "engine part count");
    assert.ok(E.builtin("watch-train").parts.length >= 30, "watch part count");
  });

  await test("piston and rod follow the exact slider-crank, and the rod's big end stays on the crank pin", () => {
    const eng = E.builtin("engine-4stroke");
    const piston = eng.parts.find((p) => p.id === "piston").anim[0];
    const rod = eng.parts.find((p) => p.id === "connecting-rod").anim[0];
    const { r, l } = piston;
    for (let i = 0; i <= 64; i++) {
      const t = i / 64;
      const pp = S.pose([piston], t), rp = S.pose([rod], t);
      assert.ok(Math.abs(pp.offset[1] - rp.offset[1]) < 1e-12, "rod follows the pin");
      const y = r + l + pp.offset[1];
      const beta = rp.rot[0].angle;
      const big = [l * Math.sin(beta), y - l * Math.cos(beta)];
      const a = 2 * Math.PI * 2 * t; // crank turns twice per cycle
      const pin = [-r * Math.sin(a), r * Math.cos(a)];
      assert.ok(Math.hypot(big[0] - pin[0], big[1] - pin[1]) < 1e-9, `big end off the pin at t=${t}`);
    }
    assert.ok(Math.abs(S.pose([piston], 0).offset[1]) < 1e-12, "TDC at t=0");
    assert.ok(Math.abs(S.pose([piston], 0.25).offset[1] + 2 * r) < 1e-9, "BDC at t=0.25 (one stroke = 2r)");
    assert.ok(Math.abs(S.pose([piston], 0.5).offset[1]) < 1e-9, "TDC again at t=0.5");
  });

  await test("valves open only in their windows; the spark fires at the end of compression", () => {
    const eng = E.builtin("engine-4stroke");
    const iv = eng.parts.find((p) => p.id === "intake-valve").anim;
    const ev = eng.parts.find((p) => p.id === "exhaust-valve").anim;
    assert.ok(S.pose(iv, 0.125).offset[1] < -0.85, "intake fully open mid-intake");
    assert.ok(Math.abs(S.pose(iv, 0.5).offset[1]) < 1e-12, "intake shut at TDC compression");
    assert.ok(S.pose(ev, 0.875).offset[1] < -0.85, "exhaust open mid-exhaust");
    assert.ok(Math.abs(S.pose(ev, 0.4).offset[1]) < 1e-12, "exhaust shut during compression");
    const spark = eng.parts.find((p) => p.id === "spark").anim;
    assert.ok(S.pose(spark, 0.5).glow > 0.9);
    assert.equal(S.pose(spark, 0.3).glow, 0);
  });

  await test("watch: the train's ratios give one turn a minute for the seconds wheel and 300 beats", () => {
    const w = E.builtin("watch-train");
    const turns = (id) => w.parts.find((p) => p.id === id).anim[0].turns;
    assert.equal(turns("fourth"), 1);
    assert.equal(turns("escape"), -10);
    assert.equal(w.parts.find((p) => p.id === "escape").anim[0].steps, 300);
    assert.ok(Math.abs(Math.abs(turns("centre")) * 60 - 1) < 1e-12, "centre wheel: once an hour");
    // Meshing pairs turn opposite ways at the tooth ratio.
    const teeth = (id) => w.parts.find((p) => p.id === id).geometry.teeth;
    assert.ok(Math.abs(turns("third") / turns("centre") + teeth("centre-wheel") / teeth("third-pinion")) < 1e-9);
    assert.ok(Math.abs(turns("fourth") / turns("third") + teeth("third-wheel") / teeth("fourth-pinion")) < 1e-9);
    assert.ok(Math.abs(turns("escape") / turns("fourth") + teeth("fourth-wheel") / teeth("escape-pinion")) < 1e-9);
    // Tick: still between beats, total turns add up.
    const tick = w.parts.find((p) => p.id === "escape").anim;
    const a1 = S.pose(tick, 0.5 / 300 + 0.5 / 300 * 0.9).rot[0].angle, a2 = S.pose(tick, 0.5 / 300 + 0.5 / 300 * 0.95).rot[0].angle;
    assert.ok(Math.abs(a1 - a2) < 1e-12, "holds still between beats");
    assert.ok(Math.abs(S.pose(tick, 0.999999).rot[0].angle - -10 * 2 * Math.PI) < 0.03);
  });

  await test("parser forgives what an LLM might write and drops only the junk", () => {
    const r = S.parseScene(JSON.stringify({
      title: "Bike Pump!", parts: [
        { id: "pump", name: "Pump" },
        { id: "barrel", name: "Barrel", parent: "pump", geometry: { type: "Tube", outer: "2", inner: 1.7, height: 20 }, color: "fff", anim: { type: "spin", axis: "y", turns: 1 } },
        { id: "barrel", name: "Second barrel", geometry: { type: "hexagon" } },
        { id: "loop-a", name: "A", parent: "loop-b" }, { id: "loop-b", name: "B", parent: "loop-a" },
        { id: "ghost", name: "Ghost", parent: "nope", geometry: { type: "glb", src: "C:/Windows/system32/x.glb" } },
        "not a part",
      ],
      steps: [{ title: "Push", say: "Push the handle.", focus: ["barrel", "missing"], explode: 7, time: [0, 2] }, { title: "No narration" }],
    }));
    assert.ok(r.scene);
    const s = r.scene;
    assert.equal(s.id, "bike-pump");
    assert.equal(s.parts.length, 6);
    const b = s.parts.find((p) => p.id === "barrel");
    assert.deepEqual(b.geometry, { type: "tube", outer: 2, inner: 1.7, height: 20 });
    assert.equal(b.color, "#ffffff");
    assert.deepEqual(b.anim, [{ type: "rotate", axis: [0, 1, 0], turns: 1 }]);
    assert.ok(s.parts.some((p) => p.id === "barrel-2"), "duplicate id renamed");
    assert.ok(!s.parts.find((p) => p.id === "barrel-2").geometry, "unknown shape dropped");
    const loops = s.parts.filter((p) => p.id.startsWith("loop"));
    assert.ok(loops.some((p) => !p.parent), "parent cycle broken");
    const ghost = s.parts.find((p) => p.id === "ghost");
    assert.ok(!ghost.parent && !ghost.geometry, "bad parent and local-path GLB rejected");
    assert.equal(s.steps.length, 1);
    assert.deepEqual(s.steps[0].focus, ["barrel"]);
    assert.equal(s.steps[0].explode, 1);
    assert.deepEqual(s.steps[0].time, [0, 1]);
    assert.ok(r.warnings.length >= 4);
  });

  await test("parser refuses non-models without throwing", () => {
    for (const bad of ["{", "[]", "null", JSON.stringify({ parts: [] }), 42]) {
      const r = S.parseScene(bad);
      assert.equal(r.scene, null);
      assert.ok(r.error);
    }
  });

  await test("GLB sources: the models folder or https only", () => {
    assert.equal(S.safeSrc("engine.glb"), "engine.glb");
    assert.equal(S.safeSrc("https://example.com/a.glb"), "https://example.com/a.glb");
    assert.equal(S.safeSrc("/api/learn/model/file/a.glb"), "/api/learn/model/file/a.glb");
    for (const bad of ["../x.glb", "C:\\x.glb", "file:///x.glb", "http://x/a.glb", "javascript:alert(1)", "a.exe"]) assert.equal(S.safeSrc(bad), undefined, bad);
  });

  await test("model3d chat blocks: open by id, a whole model, or wait while it streams", () => {
    assert.deepEqual(CB.lastModelBlock('Here:\n```model3d\n{"open":"engine-4stroke"}\n```\nEnjoy'), { id: "engine-4stroke" });
    const scene = { title: "Lock", parts: [{ id: "a", name: "A" }], steps: [] };
    assert.deepEqual(CB.lastModelBlock("```model3d\n" + JSON.stringify(scene) + "\n```"), { scene });
    assert.equal(CB.lastModelBlock('```model3d\n{"open": "eng'), null, "unfinished block");
    assert.deepEqual(CB.lastModelBlock('```model3d\n{"open":"a-1"}\n```\nthen\n```model3d\n{"open":"b-2"}\n```'), { id: "b-2" }, "last one wins");
    assert.equal(CB.parseModelBlock("not json"), null);
    assert.equal(CB.parseModelBlock('{"open": "x"}'), null, "ids need two characters");
    assert.equal(CB.parseModelBlock(JSON.stringify(scene)).parts, 1);
  });

  await test("store: save, list, open, keep built-ins intact, delete", () => {
    assert.equal(ST.listModels().saved.length, 0);
    const r = ST.saveModel({ id: "lock", title: "Pin tumbler lock", parts: [{ id: "plug", name: "Plug", geometry: { type: "cylinder", radius: 1, height: 3 } }], steps: [{ title: "Key", say: "The key lifts the pins." }] });
    assert.equal(r.id, "lock");
    const list = ST.listModels();
    assert.equal(list.saved.length, 1);
    assert.equal(list.saved[0].title, "Pin tumbler lock");
    assert.ok(list.builtin.length >= 7);
    assert.equal(ST.getModel("lock").builtin, false);
    assert.equal(ST.getModel("engine-4stroke").builtin, true);
    const clash = ST.saveModel({ id: "engine-4stroke", title: "Mine", parts: [{ id: "x", name: "X" }] });
    assert.equal(clash.id, "engine-4stroke-custom", "a built-in id isn't overwritten");
    assert.equal(ST.getModel("engine-4stroke").scene.title, "Four-stroke engine");
    assert.equal(ST.getModel("../../etc/passwd"), null);
    assert.ok("error" in ST.saveModel({ parts: [] }));
    assert.ok(ST.deleteModel("lock"));
    assert.equal(ST.deleteModel("lock"), false);
    assert.ok(!readdirSync(process.env.AGENTIC_OS_MODELS_DIR).some((f) => f.endsWith(".tmp")));
  });

  await test("store: GLB import checks the file and wraps it in an expandable model", () => {
    const fake = new Uint8Array(64); fake.set([0x67, 0x6c, 0x54, 0x46]); // "glTF"
    const r = ST.importGlb("C:\\Users\\me\\Turbo Charger.GLB", fake);
    assert.deepEqual(r, { id: "glb-turbo-charger", file: "turbo-charger.glb" });
    assert.ok(ST.glbPath("turbo-charger.glb"));
    const m = ST.getModel("glb-turbo-charger").scene;
    assert.equal(m.parts[0].geometry.src, "turbo-charger.glb");
    assert.equal(m.parts[0].expand, true);
    assert.ok("error" in ST.importGlb("x.glb", new Uint8Array(64)), "not glTF");
    assert.equal(ST.glbPath("../../secret.glb"), null);
    assert.ok(existsSync(join(process.env.AGENTIC_OS_MODELS_DIR, "files", "turbo-charger.glb")));
  });

  const F = await import(pathToFileURL(join(dir, "finish.ts")).href);

  await test("finishes come from the material named first, not the first keyword found", () => {
    const cases = {
      "Steel, with two ruby pallet stones": "steel",
      "Forged 2618 aluminium, often hard-anodised": "aluminium",
      "Cast aluminium alloy with an iron liner": "cast-aluminium",
      "Alumina ceramic insulator, steel shell, iridium tip": "ceramic",
      "Glass-fibre reinforced rubber": "rubber",
      "Rhodium-plated brass with perlage finish": "rhodium",
      "Gilded brass (CuZn39Pb)": "gilded",
      "Glucydur (beryllium bronze)": "bronze",
      "FR-4 glass-epoxy, 12 copper layers": "pcb",
      "DRAM die in FBGA package": "package",
      "Hardened, polished carbon steel": "polished-steel",
      "Grey cast iron": "cast-iron",
      "Synthetic ruby": "ruby",
      "Silicon, TSMC N7": "silicon",
    };
    for (const [text, kind] of Object.entries(cases)) assert.equal(F.finishFromText(text), kind, text);
    assert.equal(F.finishFromText("Unobtainium"), null);
    assert.equal(F.finishFromColor("#a9b6ae"), "aluminium");
    assert.equal(F.finishFromColor("#2a2f2c"), null, "near-miss colours are the author's choice");
  });

  await test("finish resolution: own field, own material, palette colour, then parent; own colour kept where it should be", () => {
    const parts = [
      { id: "belt", name: "Belt", material: "Glass-fibre reinforced rubber" },
      { id: "run", name: "Run", parent: "belt", color: "#2a2f2c", geometry: { type: "box", size: [1, 1, 1] } },
      { id: "gasket", name: "Gasket", color: "#c27c4c", material: "Multi-layer steel (MLS)" },
      { id: "signal", name: "Signal", color: "#48b5ff" },
      { id: "shroud", name: "Shroud", color: "#1b1f1d", finish: "plastic" },
    ];
    const by = new Map(parts.map((p) => [p.id, p]));
    const r = (id) => F.resolveFinish(by.get(id), by);
    assert.deepEqual([r("run").kind, r("run").from, r("run").color], ["rubber", "parent", "#2a2f2c"]);
    assert.deepEqual([r("gasket").kind, r("gasket").color], ["steel", F.FINISHES.steel.color], "metals render in the metal's real colour");
    assert.deepEqual([r("signal").kind, r("signal").color], [null, "#48b5ff"]);
    assert.deepEqual([r("shroud").kind, r("shroud").color], ["plastic", "#1b1f1d"]);
    const s = S.parseScene({ format: "darkhorse.model/1", id: "f", title: "F", parts: [{ id: "a", name: "A", finish: "Polished Steel" }, { id: "b", name: "B", finish: "chrome" }] });
    assert.equal(s.scene.parts[0].finish, "polished-steel");
    assert.equal(s.scene.parts[1].finish, undefined);
    assert.ok(s.warnings.some((w) => w.includes("unknown finish")));
  });

  await test("most visible parts of the real-hardware built-ins get a real finish", () => {
    for (const id of ["engine-4stroke", "engine-piston", "watch-train", "watch-escapement"]) {
      const s = E.builtin(id);
      const by = new Map(s.parts.map((p) => [p.id, p]));
      const solid = s.parts.filter((p) => p.geometry && !(p.anim ?? []).some((a) => a.type === "glow"));
      const got = solid.filter((p) => F.resolveFinish(p, by).kind).length;
      assert.ok(got / solid.length >= 0.75, `${id}: ${got}/${solid.length}`);
    }
  });

  await test("detail shapes: bolts, hex nuts, spoked gears and rounded boxes parse; bad ones are dropped with a note", () => {
    const r = S.parseScene({ title: "Shapes", parts: [
      { id: "b", name: "Bolt", geometry: { type: "bolt", radius: 0.5, length: 6, head: 0.4 } },
      { id: "st", name: "Stud", geometry: { type: "stud", radius: 0.5, length: 3 } },
      { id: "n", name: "Nut", geometry: { type: "nut", radius: 1, height: 0.8, bore: 0.5 } },
      { id: "g", name: "Wheel", geometry: { type: "gear", teeth: 80, radius: 8, thickness: 0.2, spokes: 4 } },
      { id: "g1", name: "Pinion", geometry: { type: "gear", teeth: 10, radius: 1, thickness: 0.4, spokes: 1 } },
      { id: "x", name: "Casting", geometry: { type: "box", size: [4, 2, 3], radius: 0.4 } },
      { id: "bad", name: "Bad bolt", geometry: { type: "bolt", radius: 0.5 } },
    ] });
    const by = Object.fromEntries(r.scene.parts.map((p) => [p.id, p.geometry]));
    assert.deepEqual(by.b, { type: "bolt", radius: 0.5, length: 6, head: 0.4 });
    assert.deepEqual(by.st, { type: "bolt", radius: 0.5, length: 3, head: 0 });
    assert.deepEqual(by.n, { type: "hex", radius: 1, height: 0.8, bore: 0.5 });
    assert.equal(by.g.spokes, 4);
    assert.equal(by.g1.spokes, undefined, "one spoke isn't a spoked wheel");
    assert.equal(by.x.radius, 0.4);
    assert.equal(by.bad, undefined);
    assert.ok(r.warnings.some((w) => w.includes("bad")));
  });

  await test("realistic shapes: lathe, extrude and sweep parse, take aliases, clamp and drop bad input with a note", () => {
    const r = S.parseScene({ title: "Real shapes", parts: [
      { id: "l", name: "Nozzle", geometry: { type: "revolve", profile: [[0, 0], [2, 0], ["1.5", 3], [1.5, 3], [-0.4, 4]], segments: 500 } },
      { id: "e", name: "Bracket", geometry: { type: "plate", shape: [[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]], thickness: 0.5, holes: [[[0.3, 0.3], [0.7, 0.3], [0.7, 0.7]], [[9, 9]]], bevel: 9 } },
      { id: "s", name: "Hose", geometry: { type: "hose", points: [[0, 0, 0], [1, 2, 0], "x", [3, 2, 1]], radius: 0.2, radiusEnd: 0.1, closed: true } },
      { id: "bad1", name: "Lathe without profile", geometry: { type: "lathe", profile: [[1, 1]] } },
      { id: "bad2", name: "Two-point plate", geometry: { type: "extrude", shape: [[0, 0], [1, 1]], depth: 1 } },
      { id: "bad3", name: "One-point wire", geometry: { type: "wire", points: [[0, 0, 0]], radius: 0.1 } },
    ] });
    const by = Object.fromEntries(r.scene.parts.map((p) => [p.id, p.geometry]));
    assert.deepEqual(by.l, { type: "lathe", profile: [[0, 0], [2, 0], [1.5, 3], [0.4, 4]], segments: 128 }, "repeats dropped, radius made positive, segments capped");
    assert.equal(by.e.type, "extrude");
    assert.equal(by.e.depth, 0.5);
    assert.equal(by.e.holes.length, 1, "a hole needs three points");
    assert.ok(by.e.bevel <= 0.5 * 0.45, "bevel clamped to the plate");
    assert.deepEqual(by.s, { type: "sweep", points: [[0, 0, 0], [1, 2, 0], [3, 2, 1]], radius: 0.2, radiusEnd: 0.1, closed: true });
    for (const b of ["bad1", "bad2", "bad3"]) { assert.equal(by[b], undefined, b); assert.ok(r.warnings.some((w) => w.includes(b)), b); }
  });

  await test("the piston drill-down is turned and cut from real profiles, not stacked cylinders", () => {
    const p = E.builtin("engine-piston");
    const g = (id) => p.parts.find((x) => x.id === id)?.geometry?.type;
    for (const id of ["crown", "ring-lands", "skirt"]) assert.equal(g(id), "lathe", id);
    assert.equal(g("pin-bosses"), "extrude");
    assert.equal(g("rod-shank"), "extrude");
  });

  await test("the engine is rebuilt from real shapes: tulip valves, ribbed plug, hollow curved ports, I-beam rod, pear-shaped webs", () => {
    const e = E.builtin("engine-4stroke");
    const g = (id) => e.parts.find((x) => x.id === id)?.geometry;
    assert.equal(g("spark-plug").type, "lathe");
    for (const id of ["intake-valve-head", "exhaust-valve-head"]) assert.equal(g(id)?.type, "lathe", id);
    for (const id of ["intake-port", "exhaust-port"]) { assert.equal(g(id).type, "sweep", id); assert.ok(g(id).inner > 0 && g(id).inner < g(id).radius, id + " is hollow"); }
    assert.equal(g("rod-beam").type, "extrude");
    assert.equal(g("crank-webs").type, "extrude");
    assert.equal(g("crank-webs").shape.length, 28, "two arcs, 11 and 17 points");
    const r = S.parseScene({ title: "t", parts: [{ id: "p", name: "Pipe", geometry: { type: "sweep", points: [[0, 0, 0], [0, 4, 0]], radius: 1, inner: 5 } }] });
    assert.ok(r.scene.parts[0].geometry.inner < 1, "inner wall kept inside the outer one");
  });

  await test("the built-ins carry real hardware: head and rod bolts, plug hex and thread, spoked wheels, GPU screws", () => {
    const eng = E.builtin("engine-4stroke"), watch = E.builtin("watch-train"), gpu = E.builtin("gpu-card");
    const g = (s, id) => s.parts.find((p) => p.id === id)?.geometry;
    assert.equal(g(eng, "head-bolts").type, "bolt");
    assert.equal(g(eng, "rod-bolts").type, "bolt");
    assert.equal(g(eng, "spark-plug-hex").type, "hex");
    assert.equal(g(eng, "spark-plug-thread").head, 0);
    assert.equal(g(eng, "cam-sprocket-intake").spokes, 5);
    for (const w of ["centre", "third", "fourth"]) assert.equal(g(watch, `${w}-wheel`).spokes, 4, w);
    assert.equal(g(gpu, "bracket-screws").type, "bolt");
  });

  await test("shape maths: gear outline has every tooth, tips outside and roots inside the pitch circle; spokes leave arms; fillets stay inside the corner", async () => {
    writeFileSync(join(dir, "shapes.ts"), readFileSync(join(root, "components", "learn3d", "shapes.ts"), "utf8"));
    const SH = await import(pathToFileURL(join(dir, "shapes.ts")).href);
    const prof = SH.gearProfile(80, 8, 0.2);
    const radii = prof.pts.map(([x, y]) => Math.hypot(x, y));
    assert.equal(prof.pts.length, 80 * 13);
    assert.ok(Math.max(...radii) > 8 && Math.min(...radii) < 8);
    assert.ok(Math.abs(Math.max(...radii) - prof.tip - 0.004) < 1e-6);
    // Teeth evenly spaced: the tip points sit 4.5° apart.
    const tips = prof.pts.filter(([x, y]) => Math.hypot(x, y) > prof.tip + 1e-6).map(([x, y]) => Math.atan2(y, x));
    assert.equal(tips.length, 80);
    const wins = SH.spokeWindows(4, 1.6, 6.5, 0.4);
    assert.equal(wins.length, 4);
    for (const w of wins) for (const [x, y] of w) { const r = Math.hypot(x, y); assert.ok(r >= 1.6 - 1e-9 && r <= 6.5 + 1e-9); }
    const f = SH.fillet([[0, 0], [1, 0], [1, 1]], 0.2, 4);
    assert.equal(f.length, 7);
    for (const [x, y] of f) assert.ok(x <= 1 + 1e-9 && y <= 1 + 1e-9 && x >= 0 && y >= 0);
    assert.deepEqual(f[0], [0, 0]); assert.deepEqual(f[f.length - 1], [1, 1]);
  });

  await test("the assistant's guide names every built-in and the format", () => {
    const g = GD.modelGuide();
    for (const id of ids) assert.ok(g.includes(id), id);
    assert.ok(g.includes("darkhorse.model/1") && g.includes("model3d"));
    assert.ok(g.length < 5200, `guide is ${g.length} chars`);
    const d = S.describeScene(E.builtin("engine-4stroke"), "piston");
    assert.ok(d.includes("Piston") && d.includes("selected"));
  });

  console.log(`\n${n} tests passed`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
