/**
 * Built-in 3D explainers for the Learning Station. Each is a plain scene document
 * (the same format Celeste writes from chat), built from code so the parts come
 * pre-split, named and annotated: they explode, label and drill down for free.
 *
 *   engine-4stroke  → engine-piston                 (system → assembly → parts)
 *   watch-train     → watch-escapement              (gear train → escapement)
 *   gpu-card        → gpu-die → gpu-wgp             (graphics card → chip → compute unit)
 *
 * Sizes are schematic, not to scale where noted. The GPU follows AMD's public
 * RDNA 2 material (the Navi 22 chip in an RX 6700 XT) at a conceptual level.
 */

import { FORMAT, type Part, type Scene, type Step, type Vec3 } from "./scene";

const C = {
  steel: "#8d9c95", dark: "#4a5752", alu: "#a9b6ae", iron: "#5f6b66", brass: "#b9a266", gold: "#c9a948",
  ruby: "#c23a5e", copper: "#c27c4c", pcb: "#1d4a37", chip: "#262c2a", silicon: "#3d4f63", green: "#39ff88",
  amber: "#ffb347", blue: "#48b5ff", red: "#ff5a4a", white: "#d9e4de",
};

const scene = (s: Omit<Scene, "format">): Scene => ({ format: FORMAT, ...s });

// ---- 1. Four-stroke engine ------------------------------------------------------

function engine(): Scene {
  // One cylinder. 1 unit = 10 mm. Bore 86 mm, stroke 86 mm, rod 144 mm.
  const r = 4.3, l = 14.4, deck = 23.3;
  const tdc = r + l; // piston pin height at top dead centre
  const crank = { type: "rotate" as const, axis: [0, 0, 1] as Vec3, turns: 2 };
  const camY = deck + 8.7; // cam centre: base circle just clears the bucket tappet
  // Belt runs: from the crank pulley's edge (x = ±2.1) up to the cam pulleys' outer edge (x = ±6.2).
  const beltLen = Math.hypot(4.1, camY), beltTilt = (Math.atan2(4.1, camY) * 180) / Math.PI;
  const parts: Part[] = [
    { id: "engine", name: "Single-cylinder four-stroke engine", kind: "system", function: "Turns the heat of burning fuel into a spinning shaft, two crank turns per cycle.", description: "Every engine in a car repeats this one cylinder: suck, squeeze, bang, blow. Multi-cylinder engines just offset the cycles so one is always on its power stroke.", specs: { Bore: "86 mm", Stroke: "86 mm", "Displacement": "≈500 cc", "Compression ratio": "10.5 : 1" } },

    // Block and head (see-through so the moving parts show)
    { id: "block", name: "Cylinder block", parent: "engine", kind: "assembly", function: "The engine's skeleton: holds the cylinder, carries the crankshaft bearings and the coolant passages.", material: "Cast aluminium alloy with an iron liner", connects: ["crankshaft", "head", "oil-pan"] },
    { id: "liner", name: "Cylinder liner", parent: "block", geometry: { type: "tube", outer: 6.2, inner: 4.36, height: 15.3 }, position: [0, deck - 7.65, 0], color: C.iron, opacity: 0.28, metal: 0.6, rough: 0.5, function: "The hard, honed bore the piston rings seal against.", material: "Centrifugally cast iron, cross-hatch honed", connects: ["piston", "block"], specs: { "Bore": "86.0 mm", "Hone angle": "≈45°" } },
    { id: "crankcase", name: "Crankcase", parent: "block", geometry: { type: "box", size: [17, 12, 13], radius: 0.8 }, position: [0, 1.5, 0], color: C.alu, opacity: 0.12, function: "Encloses the spinning crank and holds the main bearings.", material: "Cast aluminium", connects: ["crankshaft", "oil-pan"], explode: [0, 0, 9] },
    { id: "oil-pan", name: "Oil pan (sump)", parent: "engine", geometry: { type: "box", size: [16, 3.5, 12], radius: 0.7 }, position: [0, -6.3, 0], color: C.dark, opacity: 0.35, function: "Holds the oil the pump sends to every bearing; the crank's spin also splashes oil onto the cylinder walls.", material: "Pressed steel", connects: ["crankcase"], explode: [0, -8, 0] },
    { id: "head", name: "Cylinder head", parent: "engine", kind: "assembly", function: "Closes the top of the cylinder, holds the valves, ports, spark plug and camshafts.", material: "Cast aluminium alloy", connects: ["block", "valvetrain"], explode: [0, 10, 0] },
    { id: "head-casting", name: "Head casting", parent: "head", geometry: { type: "box", size: [16, 9, 12], radius: 0.8 }, position: [0, deck + 4.5, 0], color: C.alu, opacity: 0.14, function: "Forms the combustion chamber roof and the intake and exhaust ports.", material: "A356 aluminium, T6 heat-treated" },
    { id: "head-gasket", name: "Head gasket", parent: "head", geometry: { type: "tube", outer: 7.5, inner: 4.4, height: 0.15 }, position: [0, deck + 0.08, 0], color: C.copper, metal: 0.7, function: "Seals combustion pressure, coolant and oil between block and head.", material: "Multi-layer steel (MLS)" },
    { id: "intake-port", name: "Intake port", parent: "head", geometry: { type: "sweep", radius: 1.15, radiusEnd: 1.35, inner: 0.95, points: [[-2.1, deck + 0.7, 0], [-2.4, deck + 2.6, 0], [-4.2, deck + 4.0, 0], [-7.4, deck + 4.6, 0], [-10.5, deck + 4.9, 0]] }, color: C.blue, opacity: 0.35, anim: [{ type: "glow", windows: [[-0.02, 0.27]], color: C.blue }], function: "Carries the fresh air-fuel mixture to the intake valve.", connects: ["intake-valve"], explode: [-6, 0, 0] },
    { id: "exhaust-port", name: "Exhaust port", parent: "head", geometry: { type: "sweep", radius: 1.0, radiusEnd: 1.2, inner: 0.8, points: [[2.1, deck + 0.7, 0], [2.4, deck + 2.6, 0], [4.2, deck + 3.8, 0], [7.2, deck + 3.4, 0], [10.5, deck + 2.6, 0]] }, color: C.amber, opacity: 0.35, anim: [{ type: "glow", windows: [[0.72, 1.02]], color: C.amber }], function: "Leads the burnt gas out to the exhaust manifold.", connects: ["exhaust-valve"], explode: [6, 0, 0] },
    { id: "chamber", name: "Combustion (flame front)", parent: "head", geometry: { type: "sphere", radius: 3.6 }, scale: [1.15, 0.45, 1.15], position: [0, deck + 0.4, 0], color: C.amber, opacity: 0, anim: [{ type: "glow", windows: [[0.5, 0.64]], color: "#ff7a2a", fade: true }], function: "The mixture burns in about 2 ms, pressure jumps to roughly 60 bar and shoves the piston down.", specs: { "Peak gas temp": "≈2,500 °C", "Peak pressure": "≈60 bar" } },
    { id: "head-bolts", name: "Head bolts (4)", parent: "head", kind: "part", geometry: { type: "bolt", radius: 0.5, length: 9.4, head: 0.55 }, position: [-6.4, deck + 9, -4.6], repeat: { count: 2, offset: [12.8, 0, 0], count2: 2, offset2: [0, 0, 9.2] }, color: C.dark, finish: "dark-steel", function: "Clamp the head to the block hard enough to hold 60 bar of combustion pressure without the gasket leaking.", material: "Torque-to-yield alloy steel, black oxide", connects: ["head-casting", "head-gasket", "block"], specs: { Thread: "M10 × 1.5", Torque: "≈30 Nm + 90° + 90°" }, explode: [0, 7, 0] },
    { id: "spark-plug", name: "Spark plug", parent: "head", geometry: { type: "lathe", profile: [[0, -0.6], [0.5, -0.6], [0.5, 0], ...[0, 1, 2, 3, 4].flatMap((i): [number, number][] => [[0.5, 0.1 + i * 0.25], [0.43, 0.18 + i * 0.25], [0.43, 0.27 + i * 0.25], [0.5, 0.35 + i * 0.25]]), [0.5, 1.4], [0.22, 1.55], [0.22, 1.8], [0.3, 1.85], [0.3, 2.15], [0.2, 2.25], [0, 2.25]] }, position: [0, deck + 4.0, 0], color: C.white, function: "Fires a ~25 kV spark just before top dead centre to light the squeezed mixture.", material: "Alumina ceramic insulator, steel shell, iridium tip", connects: ["chamber"], explode: [0, 6, 0] },
    { id: "spark-plug-hex", name: "Plug shell hex", parent: "spark-plug", kind: "subpart", geometry: { type: "hex", radius: 0.95, height: 0.8 }, position: [0, -1.0, 0], color: C.steel, function: "The 16 mm hex a plug socket grips.", material: "Zinc-plated steel" },
    { id: "spark-plug-thread", name: "Plug thread", parent: "spark-plug", kind: "subpart", geometry: { type: "bolt", radius: 0.62, length: 1.3, head: 0 }, position: [0, -1.4, 0], color: C.steel, function: "Screws into the head; the thread also carries the plug's heat into the head.", material: "Zinc-plated steel", specs: { Thread: "M14 × 1.25" } },
    { id: "spark", name: "Spark gap", parent: "spark-plug", kind: "subpart", geometry: { type: "sphere", radius: 0.45 }, position: [0, -2.7, 0], color: "#ffffaa", opacity: 0.2, anim: [{ type: "glow", windows: [[0.485, 0.515]], color: "#ffffcc", fade: true }], function: "The 0.8 mm gap the spark jumps." },

    // Valvetrain
    { id: "valvetrain", name: "Valvetrain", parent: "head", kind: "assembly", function: "Opens each valve at exactly the right moment, once every two crank turns.", connects: ["crankshaft"] },
    ...valve("intake", -2.1, deck, [-0.02, 0.27], C.steel, "Lets the air-fuel mixture in during the intake stroke.", "Hardened steel, chrome-plated stem"),
    ...valve("exhaust", 2.1, deck, [0.72, 1.02], "#a27e6a", "Lets the burnt gas out during the exhaust stroke; runs hotter (≈700 °C).", "Austenitic heat-resistant steel, sodium-filled stem"),
    ...camshaft("intake", -2.1, camY, 0.125),
    ...camshaft("exhaust", 2.1, camY, 0.875),
    { id: "timing-belt", name: "Timing belt", parent: "valvetrain", kind: "part", function: "Ties the camshafts to the crank so the valves stay in step with the piston.", material: "Glass-fibre reinforced rubber", connects: ["crank-sprocket", "cam-sprocket-intake", "cam-sprocket-exhaust"], explode: [0, 0, 4] },
    ...[-1, 1].map((side): Part => ({ id: `timing-belt-${side < 0 ? "left" : "right"}`, name: `Belt run (${side < 0 ? "slack" : "tight"} side)`, parent: "timing-belt", kind: "subpart", geometry: { type: "box", size: [0.35, beltLen, 1.2] }, position: [side * 4.15, camY / 2, 8.2], rotation: [0, 0, -side * beltTilt], color: "#2a2f2c", rough: 0.9, opacity: 0.8 })),

    // Moving parts: piston, rod, crank
    { id: "piston", name: "Piston", parent: "engine", kind: "assembly", position: [0, tdc, 0], anim: [{ type: "piston", axis: [0, 1, 0], r, l, turns: 2 }], function: "Takes the gas pressure and passes it to the rod; seals the chamber with its rings.", material: "Forged aluminium alloy (2618)", connects: ["connecting-rod", "liner"], detail: "engine-piston", specs: { "Speed at mid-stroke": "≈20 m/s at 6,000 rpm" }, explode: [0, 6, 0] },
    { id: "piston-body", name: "Piston body", parent: "piston", geometry: { type: "cylinder", radius: 4.25, height: 6 }, position: [0, 1.3, 0], color: C.alu, metal: 0.5, rough: 0.35, function: "Crown on top, skirt below; the skirt keeps it from rocking in the bore." },
    { id: "rings", name: "Piston rings", parent: "piston", geometry: { type: "torus", radius: 4.2, tube: 0.1 }, rotation: [90, 0, 0], position: [0, 2.2, 0], repeat: { count: 3, offset: [0, 0.65, 0] }, color: C.dark, metal: 0.8, function: "Two compression rings seal the gas; the bottom oil ring scrapes oil off the wall.", material: "Cast iron / steel, chrome or nitride coated" },
    { id: "wrist-pin", name: "Wrist (gudgeon) pin", parent: "piston", geometry: { type: "cylinder", radius: 1.1, height: 7.2 }, rotation: [90, 0, 0], color: C.steel, metal: 0.9, rough: 0.2, function: "The hinge between piston and rod.", material: "Case-hardened steel tube", connects: ["piston-body", "connecting-rod"] },

    { id: "connecting-rod", name: "Connecting rod", parent: "engine", kind: "assembly", position: [0, tdc, 0], anim: [{ type: "rod", axis: [0, 1, 0], pivot: [0, 0, 1], r, l, turns: 2 }], function: "Turns the piston's up-and-down push into the crank's rotation, swinging side to side as it goes.", material: "Forged steel, I-beam section", connects: ["wrist-pin", "crank-pin"], explode: [0, 0, -7], specs: { Length: "144 mm centre to centre" } },
    { id: "rod-small-end", name: "Small end", parent: "connecting-rod", geometry: { type: "tube", outer: 1.75, inner: 1.15, height: 2.2 }, rotation: [90, 0, 0], color: C.steel, metal: 0.8, function: "Rides on the wrist pin with a bronze bushing." },
    { id: "rod-beam", name: "Rod beam", parent: "connecting-rod", geometry: { type: "extrude", depth: 1.3, bevel: 0.3, round: 0.3, shape: [[-0.75, -1.2], [-0.65, -2.6], [-0.95, -l + 4.2], [-2.0, -l + 2.6], [2.0, -l + 2.6], [0.95, -l + 4.2], [0.65, -2.6], [0.75, -1.2]] }, color: C.steel, metal: 0.8, function: "Carries up to several tonnes of force in compression and tension each cycle." },
    { id: "rod-big-end", name: "Big end and bearing shells", parent: "connecting-rod", geometry: { type: "tube", outer: 3.1, inner: 2.25, height: 2.4 }, rotation: [90, 0, 0], position: [0, -l, 0], color: C.steel, metal: 0.8, function: "Clamps round the crank pin on a pressure-fed oil film; split so it can be bolted on.", material: "Steel with tri-metal bearing shells", connects: ["crank-pin"] },

    { id: "rod-bolts", name: "Rod cap bolts", parent: "connecting-rod", kind: "subpart", geometry: { type: "bolt", radius: 0.32, length: 3.0, head: 0.4 }, rotation: [180, 0, 0], position: [-2.45, -l - 1.55, 0], repeat: { count: 2, offset: [4.9, 0, 0] }, color: C.dark, finish: "dark-steel", function: "Clamp the bearing cap to the rod. They stretch a little every revolution, so they're used once.", material: "Heat-treated alloy steel", specs: { Thread: "M8 × 1" } },
    { id: "crankshaft", name: "Crankshaft", parent: "engine", kind: "assembly", anim: [crank], function: "Turns the rod's push into rotation. Its counterweights balance the piston and rod.", material: "Forged steel, induction-hardened journals", connects: ["connecting-rod", "flywheel", "timing-belt"], specs: { "Crank radius": "43 mm (half the stroke)" }, explode: [0, -4, 0] },
    { id: "main-journal-front", name: "Main journal (front)", parent: "crankshaft", geometry: { type: "cylinder", radius: 2.6, height: 3.2 }, rotation: [90, 0, 0], position: [0, 0, 4.4], color: C.steel, metal: 0.9, rough: 0.2, function: "Spins in a main bearing in the block." },
    { id: "main-journal-rear", name: "Main journal (rear)", parent: "crankshaft", geometry: { type: "cylinder", radius: 2.6, height: 3.2 }, rotation: [90, 0, 0], position: [0, 0, -4.4], color: C.steel, metal: 0.9, rough: 0.2, function: "Spins in a main bearing in the block." },
    { id: "crank-webs", name: "Crank webs and counterweights", parent: "crankshaft", geometry: { type: "extrude", depth: 1.3, shape: [[2.511, 4.973], [2.252, 5.6], [1.838, 6.138], [1.3, 6.552], [0.673, 6.811], [0.0, 6.9], [-0.673, 6.811], [-1.3, 6.552], [-1.838, 6.138], [-2.252, 5.6], [-2.511, 4.973], [-6.014, -2.189], [-5.611, -3.078], [-5.077, -3.896], [-4.426, -4.623], [-3.671, -5.243], [-2.831, -5.74], [-1.925, -6.104], [-0.974, -6.326], [-0.0, -6.4], [0.974, -6.326], [1.925, -6.104], [2.831, -5.74], [3.671, -5.243], [4.426, -4.623], [5.077, -3.896], [5.611, -3.078], [6.014, -2.189]] }, position: [0, 0, 1.95], repeat: { count: 2, offset: [0, 0, -3.9] }, color: C.iron, metal: 0.7, function: "Join the journals to the pin; the heavy lower ends offset the piston's weight." },
    { id: "crank-pin", name: "Crank pin", parent: "crankshaft", geometry: { type: "cylinder", radius: 2.2, height: 2.6 }, rotation: [90, 0, 0], position: [0, r, 0], color: C.steel, metal: 0.9, rough: 0.2, function: "Offset 43 mm from the axis: the rod's big end turns round it.", connects: ["rod-big-end"] },
    { id: "crank-sprocket", name: "Crank timing pulley (20 teeth)", parent: "crankshaft", geometry: { type: "gear", teeth: 20, radius: 2.1, thickness: 1.2, toothDepth: 0.35, bore: 0.6 }, position: [0, 0, 8.2], color: C.dark, metal: 0.8, function: "Drives the timing belt. Half the teeth of the cam pulleys, so the cams turn at half speed.", connects: ["timing-belt"] },
    { id: "flywheel", name: "Flywheel (with ring gear)", parent: "crankshaft", geometry: { type: "gear", teeth: 96, radius: 10, thickness: 1.4, toothDepth: 0.35, bore: 1.2 }, position: [0, 0, -7.4], color: C.iron, metal: 0.8, opacity: 0.85, function: "Stores spin to carry the engine through the three strokes that don't make power; the starter motor meshes with its ring gear.", material: "Cast iron", connects: ["crankshaft"], explode: [0, 0, -8] },
  ];

  const steps: Step[] = [
    { title: "One cylinder, four strokes", say: "This is one cylinder of a four-stroke engine. Fuel burns above the piston, and the crank below turns that push into rotation. Every cycle takes two full turns of the crank.", focus: ["engine"], loop: true, explode: 0, stat: { value: "4", label: "strokes per cycle: intake, compression, power, exhaust" } },
    { title: "Piston, rod and crank", say: "The piston slides in the bore. The connecting rod links it to an offset pin on the crankshaft, so the up and down push becomes a spin, the same way your leg turns a bicycle pedal.", focus: ["piston", "connecting-rod", "crankshaft"], highlight: ["piston", "connecting-rod", "crankshaft"], xray: true, loop: true, stat: { value: "720", unit: "°", label: "of crank rotation per cycle" } },
    { title: "1 · Intake", say: "Intake. The piston moves down while the intake valve is open, so it pulls in a fresh charge of air and fuel, like drawing back a syringe.", focus: ["piston", "intake-valve"], highlight: ["intake-valve", "intake-port", "piston"], section: { axis: "z", offset: 0 }, time: [0, 0.25], stat: { value: "0–180", unit: "°", label: "intake valve open, piston going down" } },
    { title: "2 · Compression", say: "Compression. Both valves close and the piston rises, squeezing the mixture into about a tenth of its volume. Squeezed mixture burns faster and pushes harder.", focus: ["piston", "head"], highlight: ["piston"], section: { axis: "z", offset: 0 }, time: [0.25, 0.5], stat: { value: "10.5", unit: ": 1", label: "compression ratio" } },
    { title: "3 · Power", say: "Power. Just before the top, the spark plug fires. The flame races across the chamber, pressure spikes, and the gas drives the piston down hard. This is the only stroke that makes work.", focus: ["head", "piston"], highlight: ["spark-plug", "chamber", "piston"], section: { axis: "z", offset: 0 }, time: [0.47, 0.75], stat: { value: "≈60", unit: "bar", label: "peak cylinder pressure" } },
    { title: "4 · Exhaust", say: "Exhaust. The exhaust valve opens and the rising piston pushes the burnt gas out. Then the intake valve opens and the whole cycle starts again.", focus: ["piston", "exhaust-valve"], highlight: ["exhaust-valve", "exhaust-port", "piston"], section: { axis: "z", offset: 0 }, time: [0.75, 1], stat: { value: "540–720", unit: "°", label: "exhaust valve open" } },
    { title: "Valve timing", say: "The camshafts turn at half the crank's speed, because the crank pulley has half the teeth of the cam pulleys. Each egg-shaped lobe presses its valve open once per cycle.", focus: ["valvetrain"], highlight: ["cam-intake", "cam-exhaust", "crank-sprocket", "timing-belt"], loop: true, stat: { value: "2 : 1", label: "crank turns per cam turn" } },
    { title: "Pulled apart", say: "Here it is exploded. Head and valvetrain on top, then the piston and rod, the crankshaft and flywheel, and the sump at the bottom. Click any part to see what it is made of and what it touches.", focus: ["engine"], explode: 1, xray: false, section: null, time: 0.1 },
    { title: "Full speed", say: "Put back together and running. At six thousand r p m this whole cycle happens fifty times a second.", focus: ["engine"], explode: 0, loop: true, stat: { value: "50", unit: "/s", label: "power strokes at 6,000 rpm" } },
  ];
  return scene({
    id: "engine-4stroke", title: "Four-stroke engine", units: "1 unit = 10 mm",
    summary: "A single-cylinder petrol engine: piston, rod, crankshaft, valves and cams, running through intake, compression, power and exhaust.",
    camera: { position: [34, 26, 46], target: [0, 12, 0] },
    cycle: { seconds: 4, label: "crank", scale: 720 },
    parts, steps,
    sources: ["Heywood, Internal Combustion Engine Fundamentals (2nd ed.)"],
  });
}

/** A valve head's tulip profile ([r, y], bottom up): the seat face, the flared tulip, then the neck into the stem. */
const tulip = (R: number): [number, number][] => [[0, 0], [R, 0], [R, 0.1], [R - 0.3, 0.32], [0.75, 0.55], [0.4, 0.85], [0.3, 1.1], [0, 1.1]];

function valve(which: "intake" | "exhaust", x: number, deck: number, win: [number, number], color: string, fn: string, material: string): Part[] {
  const id = `${which}-valve`;
  return [
    { id, name: `${which === "intake" ? "Intake" : "Exhaust"} valve`, parent: "valvetrain", kind: "assembly", position: [x, deck, 0], anim: [{ type: "lift", axis: [0, -1, 0], lift: 0.9, windows: [win] }], function: fn, material, connects: [`cam-${which}`, `${which}-port`], specs: { "Head diameter": which === "intake" ? "34 mm" : "29 mm", Lift: "9.5 mm" }, explode: [x * 2, 0, 0] },
    { id: `${id}-head`, name: "Valve head", parent: id, kind: "subpart", geometry: { type: "lathe", profile: tulip(which === "intake" ? 1.7 : 1.45) }, color, metal: 0.8, rough: 0.3, function: "Seats on a hardened ring in the head to seal the chamber." },
    { id: `${id}-stem`, name: "Valve stem", parent: id, kind: "subpart", geometry: { type: "cylinder", radius: 0.3, height: 6.4 }, position: [0, 3.5, 0], color, metal: 0.8, function: "Slides in a bronze guide that keeps the valve centred." },
    { id: `${id}-spring`, name: "Valve spring", parent: id, kind: "subpart", geometry: { type: "helix", radius: 0.95, pitch: 0.55, turns: 7, wire: 0.13 }, position: [0, 2.6, 0], color: C.dark, metal: 0.8, function: "Snaps the valve shut and keeps it following the cam lobe.", material: "Chrome-silicon spring steel" },
    { id: `${id}-bucket`, name: "Bucket tappet", parent: id, kind: "subpart", geometry: { type: "cylinder", radius: 1.0, height: 0.7 }, position: [0, 7.05, 0], color: C.steel, metal: 0.9, function: "Takes the cam lobe's sideways scrub so the stem only feels a straight push." },
  ];
}

function camshaft(which: "intake" | "exhaust", x: number, y: number, centre: number): Part[] {
  const id = `cam-${which}`;
  return [
    { id, name: `${which === "intake" ? "Intake" : "Exhaust"} camshaft`, parent: "valvetrain", kind: "assembly", position: [x, y, 0], anim: [{ type: "rotate", axis: [0, 0, 1], turns: 1, phase: -centre }], function: "Its lobe pushes the valve open for about a quarter of the cycle.", material: "Chilled cast iron, ground lobes", connects: [`${which}-valve`, "timing-belt"], explode: [0, 5, 0] },
    { id: `${id}-shaft`, name: "Cam shaft", parent: id, kind: "subpart", geometry: { type: "cylinder", radius: 0.6, height: 16 }, rotation: [90, 0, 0], position: [0, 0, 1], color: C.iron, metal: 0.7 },
    { id: `${id}-base`, name: "Base circle", parent: id, kind: "subpart", geometry: { type: "cylinder", radius: 1.25, height: 1.4 }, rotation: [90, 0, 0], color: C.steel, metal: 0.9, function: "While the tappet rides here, the valve stays shut." },
    { id: `${id}-lobe`, name: "Cam lobe", parent: id, kind: "subpart", geometry: { type: "cylinder", radius: 0.82, height: 1.4 }, rotation: [90, 0, 0], position: [0, -1.33, 0], color: C.steel, metal: 0.9, function: "The nose of the lobe: how tall it is sets the valve lift, how wide sets how long it stays open." },
    { id: `cam-sprocket-${which}`, name: "Cam timing pulley (40 teeth)", parent: id, kind: "subpart", geometry: { type: "gear", teeth: 40, radius: 4.1, thickness: 1.2, toothDepth: 0.35, bore: 0.6, spokes: 5 }, position: [0, 0, 8.2], color: C.dark, metal: 0.8, opacity: 0.9, function: "Twice the teeth of the crank pulley: half the speed.", connects: ["timing-belt"] },
  ];
}

// ---- 1b. Piston assembly (drill-down from the engine) ----------------------------

function piston(): Scene {
  const parts: Part[] = [
    { id: "piston-assembly", name: "Piston assembly", kind: "assembly", function: "Seals the combustion chamber, carries the gas force to the rod and sheds heat to the cylinder wall.", specs: { "Mass": "≈350 g complete", "Peak load": "≈35 kN" } },
    // Turned profiles ([r, y], bottom to top): a domed crown with a fire land, real ring grooves, a barrel-ground skirt.
    { id: "crown", name: "Crown", parent: "piston-assembly", geometry: { type: "lathe", profile: [[0, -0.6], [4.22, -0.6], [4.22, 0.28], [4.1, 0.4], [3.2, 0.52], [1.6, 0.66], [0, 0.7]] }, position: [0, 3.7, 0], color: C.alu, metal: 0.5, rough: 0.3, function: "The top face the burning gas presses on; shaped with valve reliefs so the valves never hit it.", material: "Forged 2618 aluminium, often hard-anodised", explode: [0, 4, 0] },
    { id: "ring-lands", name: "Ring lands and grooves", parent: "piston-assembly", geometry: { type: "lathe", round: 0.02, profile: [[0, -1.05], [4.2, -1.05], [4.2, -0.86], [3.8, -0.86], [3.8, -0.42], [4.2, -0.42], [4.2, 0], [3.85, 0], [3.85, 0.2], [4.2, 0.2], [4.2, 0.7], [3.85, 0.7], [3.85, 0.9], [4.2, 0.9], [4.2, 1.05], [0, 1.05]] }, position: [0, 2.05, 0], color: "#97a49c", metal: 0.5, function: "Three machined grooves that hold the rings; the lands between them are the piston's most heat-stressed metal.", explode: [0, 1.5, 0] },
    { id: "skirt", name: "Skirt", parent: "piston-assembly", geometry: { type: "lathe", profile: [[3.6, 1.6], [3.6, -1.6], [4.08, -1.6], [4.19, -0.9], [4.22, 0.2], [4.2, 1.6]] }, position: [0, -0.6, 0], color: C.alu, metal: 0.5, rough: 0.35, function: "Guides the piston in the bore and takes the sideways thrust from the angled rod.", material: "Same forging, with a graphite or moly anti-scuff coating", explode: [0, -3, 0] },
    { id: "pin-bosses", name: "Pin bosses", parent: "piston-assembly", geometry: { type: "extrude", depth: 1.2, shape: [[-1.25, 1.3], [1.25, 1.3], [1.6, 0], [1.2, -1.2], [-1.2, -1.2], [-1.6, 0]], holes: [[[0.62, 0], [0.31, 0.54], [-0.31, 0.54], [-0.62, 0], [-0.31, -0.54], [0.31, -0.54]]] }, position: [0, 0, 2.6], repeat: { count: 2, offset: [0, 0, -5.2] }, color: "#97a49c", function: "Thick ribs that carry the wrist pin and pass the whole gas force into it.", explode: [0, -1, 0] },
    { id: "rings", name: "Piston ring pack", parent: "piston-assembly", kind: "assembly", function: "Three rings: two stop gas leaking down, one stops oil creeping up.", explode: [3, 0, 0] },
    { id: "top-ring", name: "Top compression ring", parent: "rings", kind: "part", geometry: { type: "torus", radius: 4.28, tube: 0.1, arc: 354 }, rotation: [90, 0, 0], position: [0, 2.85, 0], color: C.dark, metal: 0.9, function: "Gas pressure gets behind it and pushes it against the wall: the harder the bang, the tighter it seals.", material: "Steel, nitride or chrome face", specs: { "Height": "1.0 mm", "End gap": "≈0.25 mm" }, explode: [0, 1.6, 0] },
    { id: "second-ring", name: "Second (scraper) ring", parent: "rings", kind: "part", geometry: { type: "torus", radius: 4.28, tube: 0.1, arc: 354 }, rotation: [90, 0, 0], position: [0, 2.15, 0], color: C.iron, metal: 0.7, function: "Catches the gas the top ring lets by and scrapes stray oil downwards with its tapered face.", material: "Grey cast iron", explode: [0, 0.8, 0] },
    { id: "oil-ring", name: "Oil control ring", parent: "rings", kind: "assembly", function: "Two thin rails and a wavy expander: they wipe oil off the wall and drain it through holes in the groove.", explode: [0, -0.2, 0] },
    { id: "oil-rails", name: "Oil rails", parent: "oil-ring", kind: "subpart", geometry: { type: "torus", radius: 4.28, tube: 0.05 }, rotation: [90, 0, 0], position: [0, 1.25, 0], repeat: { count: 2, offset: [0, 0.32, 0] }, color: C.steel, metal: 0.9, function: "Knife-thin steel rails that scrape the oil film down to a few microns.", material: "Chrome-plated steel strip" },
    { id: "oil-expander", name: "Expander spring", parent: "oil-ring", kind: "subpart", geometry: { type: "torus", radius: 4.05, tube: 0.12 }, rotation: [90, 0, 0], position: [0, 1.41, 0], color: C.copper, metal: 0.8, function: "Pushes the rails outward so they keep scraping even as they wear." },
    { id: "wrist-pin", name: "Wrist pin", parent: "piston-assembly", kind: "part", geometry: { type: "tube", outer: 1.1, inner: 0.6, height: 7.2 }, rotation: [90, 0, 0], color: C.steel, metal: 0.95, rough: 0.15, function: "Hollow to save weight; floats in both the piston and the rod's bushing.", material: "Case-hardened 16MnCr5 steel, polished", explode: [0, 0, 6] },
    { id: "circlips", name: "Circlips", parent: "piston-assembly", kind: "subpart", geometry: { type: "torus", radius: 0.95, tube: 0.08, arc: 330 }, position: [0, 0, 3.75], repeat: { count: 2, offset: [0, 0, -7.5] }, color: C.dark, metal: 0.9, function: "Snap into grooves at each end of the pin so it can't slide out and score the bore.", explode: [0, 0, 9] },
    { id: "rod-shank", name: "Rod shank (upper)", parent: "piston-assembly", kind: "part", geometry: { type: "extrude", depth: 1.5, round: 0.15, shape: [[-1.15, -1.25], [1.15, -1.25], [0.72, -3.4], [0.62, -7.5], [-0.62, -7.5], [-0.72, -3.4]], holes: [[[-0.32, -3.6], [0.32, -3.6], [0.26, -7.1], [-0.26, -7.1]]] }, color: C.steel, metal: 0.9, rough: 0.3, function: "The top of the connecting rod's I-beam: a forged section that takes the full combustion load in compression, light enough to reverse direction 100 times a second.", material: "Forged 42CrMo4 steel", connects: ["small-end", "wrist-pin"], explode: [0, -7, 0] },
    { id: "small-end", name: "Rod small end (bushing)", parent: "piston-assembly", kind: "part", geometry: { type: "tube", outer: 1.75, inner: 1.12, height: 2.2 }, rotation: [90, 0, 0], color: C.brass, metal: 0.8, function: "The top of the connecting rod, with a bronze bushing riding on the pin.", material: "Steel rod eye, CuSn bronze bushing", explode: [0, -5, 0] },
  ];
  const steps: Step[] = [
    { title: "The piston up close", say: "Up close, a piston is more than a slug of metal. The crown takes the blast, the ring pack seals, and the skirt keeps it straight in the bore.", focus: ["piston-assembly"], stat: { value: "≈35", unit: "kN", label: "peak force on the crown" } },
    { title: "Top ring", say: "The top ring is clever: gas pressure sneaks behind it and presses it outward, so the harder the combustion, the tighter it seals.", focus: ["top-ring"], highlight: ["top-ring"], xray: true, section: { axis: "z", offset: 0 } },
    { title: "Oil control", say: "Down at the bottom, the oil ring's two thin rails scrape the wall almost dry and drain the oil back through holes behind them. Too much oil left behind would burn and smoke.", focus: ["oil-ring"], highlight: ["oil-rails", "oil-expander"], xray: true, section: { axis: "z", offset: 0 } },
    { title: "Floating pin", say: "The hollow wrist pin floats in both the piston and the rod, held in by two circlips. Letting it turn spreads the wear all the way round.", focus: ["wrist-pin"], highlight: ["wrist-pin", "circlips", "small-end", "rod-shank"], xray: true },
    { title: "Every piece", say: "And here it is apart: crown, ring lands, skirt, three rings, the pin, its clips and the top of the rod.", focus: ["piston-assembly"], explode: 1, xray: false, section: null },
  ];
  return scene({ id: "engine-piston", title: "Piston assembly", parentModel: "engine-4stroke", units: "1 unit = 10 mm", summary: "The piston, its three rings, the floating wrist pin and the rod's small end.", camera: { position: [11, 9, 14], target: [0, 1.5, 0] }, parts, steps });
}

// ---- 2. Watch gear train -----------------------------------------------------------

function watch(): Scene {
  // Module 0.2: pitch radius = 0.1 × teeth. One cycle = one minute, so the seconds hand is real time.
  const at = (from: Vec3, dist: number, deg: number): Vec3 => [from[0] + dist * Math.cos((deg * Math.PI) / 180), from[1] + dist * Math.sin((deg * Math.PI) / 180), 0];
  const centre: Vec3 = [0, 0, 0];
  const barrel = at(centre, 7.2 + 1.2, 205);
  const third = at(centre, 8 + 1, -25);
  const fourth = at(third, 7.5 + 1, 75);
  const escape = at(fourth, 8 + 0.8, 160);
  const fork = at(escape, 3.6, 115);
  const balance = at(fork, 5.0, 100);
  const z = (k: number) => k * 0.55;
  const wheel = (id: string, name: string, pos: Vec3, layer: number, teeth: number, pinion: number | null, turns: number, extra: Partial<Part> = {}, tick?: number): Part[] => {
    const anim = tick ? [{ type: "tick" as const, axis: [0, 0, 1] as Vec3, turns, steps: tick }] : [{ type: "rotate" as const, axis: [0, 0, 1] as Vec3, turns }];
    return [
      { id, name, parent: "train", kind: "assembly", position: [pos[0], pos[1], 0], anim, ...extra },
      { id: `${id}-wheel`, name: `${name.replace(/ arbor$/, "")} wheel (${teeth} teeth)`, parent: id, kind: "part", geometry: { type: "gear", teeth, radius: 0.1 * teeth, thickness: 0.22, toothDepth: 0.2, bore: 0.12, spokes: teeth >= 40 ? 4 : 5 }, position: [0, 0, z(layer + 1)], color: C.gold, metal: 0.85, rough: 0.3, function: "Drives the next pinion along the train.", material: "Gilded brass (CuZn39Pb)" },
      ...(pinion ? [{ id: `${id}-pinion`, name: `${name.replace(/ arbor$/, "")} pinion (${pinion} leaves)`, parent: id, kind: "part" as const, geometry: { type: "gear" as const, teeth: pinion, radius: 0.1 * pinion, thickness: 0.4, toothDepth: 0.2 }, position: [0, 0, z(layer)] as Vec3, color: C.steel, metal: 0.95, rough: 0.15, function: "Hardened steel 'leaves' driven by the wheel before it.", material: "Hardened, polished carbon steel" }] : []),
      { id: `${id}-arbor`, name: "Arbor (axle)", parent: id, kind: "subpart", geometry: { type: "cylinder", radius: 0.09, height: 3.4 }, rotation: [90, 0, 0], position: [0, 0, 0.9], color: C.steel, metal: 0.9, function: "Turns in two jewel bearings, one in the main plate and one in the bridge." },
    ];
  };
  const parts: Part[] = [
    { id: "movement", name: "Mechanical watch movement", kind: "system", function: "Stores energy in a spring and lets it out in exact, tiny steps to drive the hands.", specs: { Beat: "18,000 vph (2.5 Hz)", "Power reserve": "≈40 h", Jewels: "17" } },
    { id: "mainplate", name: "Main plate", parent: "movement", geometry: { type: "cylinder", radius: 15.5, height: 0.6 }, rotation: [90, 0, 0], position: [0, 0, -0.8], color: "#8f9a93", opacity: 0.35, rough: 0.6, function: "The base every wheel and bridge is mounted on; the dial sits on its other side.", material: "Rhodium-plated brass with perlage finish", explode: [0, 0, -6] },
    { id: "jewels", name: "Jewel bearings", parent: "movement", kind: "part", function: "Synthetic rubies the steel pivots spin in: almost no friction and they never wear out.", material: "Synthetic corundum (Al₂O₃)" },
    ...[centre, barrel, third, fourth, escape].map((p, i): Part => ({ id: `jewel-${i}`, name: "Jewel", parent: "jewels", kind: "subpart", geometry: { type: "tube", outer: 0.32, inner: 0.1, height: 0.2 }, rotation: [90, 0, 0], position: [p[0], p[1], -0.4], color: C.ruby, opacity: 0.9, rough: 0.1, function: "A ruby bearing for this arbor's pivot." })),
    { id: "barrel", name: "Mainspring barrel", parent: "movement", kind: "assembly", position: [barrel[0], barrel[1], 0], anim: [{ type: "rotate", axis: [0, 0, 1], turns: -1 / 360 }], function: "A drum holding the coiled mainspring; its toothed rim drives the whole train, one turn every six hours.", connects: ["centre"], explode: [-5, -3, 0] },
    { id: "barrel-drum", name: "Barrel drum (72 teeth)", parent: "barrel", geometry: { type: "gear", teeth: 72, radius: 7.2, thickness: 0.5, toothDepth: 0.2, bore: 6.4 }, position: [0, 0, z(0)], color: C.gold, metal: 0.85, opacity: 0.9, material: "Brass", function: "The outer drum; the spring's outer end hooks to it." },
    { id: "mainspring", name: "Mainspring", parent: "barrel", geometry: { type: "spiral", inner: 1.2, outer: 6.2, turns: 11, wire: 0.12 }, position: [0, 0, z(0)], color: "#cfd8d4", metal: 0.9, function: "Wound by the crown, it pushes the barrel round as it unwinds over about 40 hours.", material: "Nivaflex (Co-Ni-Cr alloy)" },
    { id: "train", name: "Going train", parent: "movement", kind: "assembly", function: "Gears that cut the barrel's slow, strong turn into the fast, light motion the escapement can meter.", connects: ["barrel", "escapement"] },
    ...wheel("centre", "Centre arbor", centre, 0, 80, 12, 1 / 60, { function: "Turns once an hour and carries the minute hand." }),
    ...wheel("third", "Third arbor", third, 1, 75, 10, -2 / 15, { function: "An in-between step that multiplies speed by 7.5." }),
    ...wheel("fourth", "Fourth (seconds) arbor", fourth, 2, 80, 10, 1, { function: "Turns once a minute and carries the seconds hand." }, 300),
    ...wheel("escape", "Escape arbor", escape, 3, 15, 8, -10, { function: "The last gear: the pallet fork lets it advance one half-tooth per beat.", detail: "watch-escapement" }, 300),
    { id: "escapement", name: "Escapement and balance", parent: "movement", kind: "assembly", function: "The watch's heartbeat: the balance swings back and forth and lets the train advance one tooth at a time.", detail: "watch-escapement", connects: ["escape"], explode: [3, 5, 2] },
    { id: "pallet-fork", name: "Pallet fork", parent: "escapement", kind: "part", position: [fork[0], fork[1], z(4)], anim: [{ type: "oscillate", axis: [0, 0, 1], amplitude: 9, count: 150 }], geometry: { type: "box", size: [0.35, 3.2, 0.2] }, color: C.steel, metal: 0.9, function: "Rocks with each swing of the balance, locking and releasing the escape wheel.", material: "Steel, with two ruby pallet stones", detail: "watch-escapement" },
    { id: "balance", name: "Balance wheel", parent: "escapement", kind: "assembly", position: [balance[0], balance[1], z(5)], anim: [{ type: "oscillate", axis: [0, 0, 1], amplitude: 200, count: 150 }], function: "The timekeeper. It swings 2.5 times a second whatever the spring's strength, because its rhythm is set by the hairspring.", material: "Glucydur (beryllium bronze)", detail: "watch-escapement" },
    { id: "balance-rim", name: "Balance rim", parent: "balance", geometry: { type: "torus", radius: 3.2, tube: 0.16 }, color: C.gold, metal: 0.9 },
    { id: "balance-arms", name: "Balance arms", parent: "balance", geometry: { type: "box", size: [6.4, 0.25, 0.15], radius: 0.06 }, color: C.gold, metal: 0.9 },
    { id: "hairspring", name: "Hairspring", parent: "balance", geometry: { type: "spiral", inner: 0.35, outer: 2.2, turns: 12, wire: 0.04 }, position: [0, 0, 0.35], color: "#9fd2ff", metal: 0.9, function: "A spiral thinner than a hair; it pulls the balance back to centre so every swing takes the same time.", material: "Nivarox (temperature-stable alloy)" },
    { id: "hands", name: "Hands", parent: "movement", kind: "assembly", function: "Show the time: the seconds hand rides the fourth arbor, the minute hand the centre arbor.", explode: [0, 0, 6] },
    { id: "seconds-hand", name: "Seconds hand", parent: "hands", kind: "part", position: [fourth[0], fourth[1], 2.6], anim: [{ type: "tick", axis: [0, 0, 1], turns: -1, steps: 300 }], function: "Moves in five little jumps each second: one per beat.", connects: ["fourth"] },
    { id: "seconds-hand-blade", name: "Seconds hand blade", parent: "seconds-hand", kind: "subpart", geometry: { type: "box", size: [0.12, 3.4, 0.05] }, position: [0, 1.4, 0], color: C.green },
    { id: "minute-hand", name: "Minute hand", parent: "hands", kind: "part", position: [0, 0, 2.75], anim: [{ type: "rotate", axis: [0, 0, 1], turns: -1 / 60 }], function: "Once round per hour, on the centre arbor.", connects: ["centre"] },
    { id: "minute-hand-blade", name: "Minute hand blade", parent: "minute-hand", kind: "subpart", geometry: { type: "box", size: [0.25, 11, 0.05] }, position: [0, 4.8, 0], color: C.white },
  ];
  const steps: Step[] = [
    { title: "A watch, opened up", say: "This is the inside of a mechanical watch. A coiled spring stores the energy, a chain of gears carries it, and a swinging balance wheel lets it out in exact little steps.", focus: ["movement"], loop: true, stat: { value: "18,000", label: "beats per hour" } },
    { title: "The mainspring", say: "It starts with the mainspring, wound up inside this barrel. As it unwinds, it turns the barrel's toothed rim, very slowly and with a lot of force: one turn every six hours.", focus: ["barrel"], highlight: ["barrel", "mainspring"], xray: true, loop: true },
    { title: "The going train", say: "Each wheel drives a much smaller pinion on the next axle, so speed multiplies at every step: the centre wheel turns once an hour, the fourth once a minute, and the escape wheel ten times a minute.", focus: ["train"], highlight: ["centre", "third", "fourth", "escape"], xray: false, loop: true, stat: { value: "×600", label: "speed-up from centre wheel to escape wheel" } },
    { title: "Seconds, in steps", say: "Watch the seconds hand. It doesn't sweep: it jumps five times every second, once per beat of the balance. That stutter is the escapement letting the gears move a tiny bit at a time.", focus: ["fourth", "hands"], highlight: ["seconds-hand", "fourth"], loop: true, stat: { value: "5", unit: "/s", label: "steps of the seconds hand" } },
    { title: "The heartbeat", say: "Here's the heartbeat. The balance wheel swings back and forth on its hairspring, and every swing rocks the pallet fork, which unlocks the escape wheel for exactly one tooth. Open the escapement for a slow-motion close up.", focus: ["escapement", "escape"], highlight: ["balance", "pallet-fork", "escape"], loop: true, stat: { value: "2.5", unit: "Hz", label: "balance frequency" } },
    { title: "Exploded", say: "Pulled apart: main plate, barrel, the four arbors of the train, the escapement and the hands. Click any wheel to see its tooth count.", focus: ["movement"], explode: 1, time: 0.3 },
  ];
  return scene({
    id: "watch-train", title: "Mechanical watch: gear train", units: "schematic (module 0.2)",
    summary: "Mainspring barrel, going train, escapement and balance of a hand-wound watch. One cycle is one real minute.",
    camera: { position: [4, -20, 26], target: [1, 2, 1] },
    cycle: { seconds: 60, label: "seconds", scale: 60 },
    parts, steps,
    sources: ["Daniels, Watchmaking", "Reymondin et al., The Theory of Horology"],
  });
}

// ---- 2b. Swiss lever escapement (drill-down) ---------------------------------------

function escapement(): Scene {
  const parts: Part[] = [
    { id: "lever-escapement", name: "Swiss lever escapement", kind: "assembly", function: "Lets the escape wheel advance one tooth per balance swing and gives the balance a small push each time.", specs: { "Escape wheel": "15 teeth", "Lift angle": "≈52°" } },
    { id: "escape-wheel", name: "Escape wheel", parent: "lever-escapement", kind: "part", position: [0, 0, 0], anim: [{ type: "tick", axis: [0, 0, 1], turns: -1 / 15, steps: 2 }], geometry: { type: "gear", teeth: 15, radius: 3.0, thickness: 0.25, toothDepth: 0.75, bore: 0.15, spokes: 5 }, color: C.steel, metal: 0.95, rough: 0.2, function: "Pushed round by the train; its club-shaped teeth are stopped and released by the pallet stones.", material: "Hardened steel", connects: ["entry-pallet", "exit-pallet"], explode: [-3, 0, 0] },
    { id: "pallet-fork", name: "Pallet fork", parent: "lever-escapement", kind: "assembly", position: [0, 4.0, 0.3], anim: [{ type: "oscillate", axis: [0, 0, 1], amplitude: 10, count: 1, phase: 0.25 }], function: "A rocking lever: one end holds two ruby stones over the escape wheel, the other end is a fork that the balance's impulse jewel knocks.", material: "Steel", explode: [0, 2, 1] },
    { id: "pallet-body", name: "Pallet arms", parent: "pallet-fork", kind: "subpart", geometry: { type: "box", size: [4.6, 0.4, 0.2] }, position: [0, -0.4, 0], color: C.steel, metal: 0.9 },
    { id: "entry-pallet", name: "Entry pallet stone", parent: "pallet-fork", kind: "subpart", geometry: { type: "box", size: [0.35, 1.1, 0.25] }, position: [-2.1, -1.2, 0], rotation: [0, 0, 12], color: C.ruby, rough: 0.1, function: "Catches a tooth (lock), then its slanted face takes a push from the tooth (impulse).", material: "Synthetic ruby" },
    { id: "exit-pallet", name: "Exit pallet stone", parent: "pallet-fork", kind: "subpart", geometry: { type: "box", size: [0.35, 1.1, 0.25] }, position: [2.1, -1.2, 0], rotation: [0, 0, -12], color: C.ruby, rough: 0.1, function: "Does the same on the other side, half a tooth later.", material: "Synthetic ruby" },
    { id: "lever", name: "Lever", parent: "pallet-fork", kind: "subpart", geometry: { type: "box", size: [0.3, 4.2, 0.2] }, position: [0, 2.0, 0], color: C.steel, metal: 0.9 },
    { id: "fork-horns", name: "Fork horns and guard pin", parent: "pallet-fork", kind: "subpart", geometry: { type: "box", size: [1.1, 0.5, 0.2] }, position: [0, 4.2, 0], color: C.steel, metal: 0.9, function: "The slot the impulse jewel drops into; the guard pin stops the fork flipping if the watch is knocked." },
    { id: "banking-pins", name: "Banking pins", parent: "lever-escapement", kind: "subpart", geometry: { type: "cylinder", radius: 0.12, height: 0.6 }, rotation: [90, 0, 0], position: [-0.9, 6.3, 0.3], repeat: { count: 2, offset: [1.8, 0, 0] }, color: C.brass, function: "Limit how far the fork can swing." },
    { id: "balance", name: "Balance assembly", parent: "lever-escapement", kind: "assembly", position: [0, 11.2, 0.6], anim: [{ type: "oscillate", axis: [0, 0, 1], amplitude: 220, count: 1 }], function: "Swings back and forth on its hairspring; each pass through the middle it unlocks the fork and takes a push.", explode: [0, 4, 0] },
    { id: "balance-rim", name: "Balance rim", parent: "balance", kind: "part", geometry: { type: "torus", radius: 4.2, tube: 0.22 }, color: C.gold, metal: 0.9, material: "Glucydur", function: "Most of the mass sits out here, for a steady swing." },
    { id: "balance-screws", name: "Timing screws", parent: "balance", kind: "subpart", geometry: { type: "sphere", radius: 0.28 }, position: [4.4, 0, 0], repeat: { count: 2, offset: [-8.8, 0, 0] }, color: C.gold, metal: 0.9, function: "Turning these in or out moves weight and trims the rate." },
    { id: "balance-arms", name: "Balance arms", parent: "balance", kind: "subpart", geometry: { type: "box", size: [8.4, 0.3, 0.2] }, color: C.gold, metal: 0.9 },
    { id: "hairspring", name: "Hairspring", parent: "balance", kind: "part", geometry: { type: "spiral", inner: 0.5, outer: 3.0, turns: 13, wire: 0.05 }, position: [0, 0, 0.5], color: "#9fd2ff", metal: 0.9, function: "Its springiness, against the balance's inertia, sets the beat: about 2.5 swings a second, even as the mainspring runs down.", material: "Nivarox", explode: [0, 0, 3] },
    { id: "roller", name: "Impulse roller", parent: "balance", kind: "part", geometry: { type: "cylinder", radius: 0.9, height: 0.25 }, rotation: [90, 0, 0], position: [0, 0, -0.5], color: C.steel, metal: 0.9, function: "A disc on the balance staff carrying the impulse jewel." },
    { id: "impulse-jewel", name: "Impulse jewel", parent: "roller", kind: "subpart", geometry: { type: "cylinder", radius: 0.16, height: 0.6 }, position: [0, -0.8, 0], color: C.ruby, function: "Flicks the fork across (unlocking the wheel) and gets a push back from it.", material: "Synthetic ruby pin", connects: ["fork-horns"] },
  ];
  const steps: Step[] = [
    { title: "Lock", say: "Slow motion now. A tooth of the escape wheel rests against a ruby pallet stone. The wheel wants to turn but it's locked, and the balance swings freely.", focus: ["escape-wheel", "pallet-fork"], highlight: ["entry-pallet", "escape-wheel"], time: 0.05 },
    { title: "Unlock", say: "As the balance swings through the middle, its impulse jewel knocks the fork. The fork tilts and slides the stone off the tooth: the wheel is free.", focus: ["lever-escapement"], highlight: ["impulse-jewel", "fork-horns", "entry-pallet"], time: [0.15, 0.25] },
    { title: "Impulse", say: "The freed tooth slides along the stone's slanted face and pushes it, and the fork passes that push back to the balance. That kick is what keeps the balance swinging.", focus: ["lever-escapement"], highlight: ["escape-wheel", "entry-pallet", "pallet-fork", "balance"], time: [0.25, 0.32], stat: { value: "≈52", unit: "°", label: "lift angle: the arc where the balance touches the fork" } },
    { title: "Drop and lock", say: "The wheel jumps a little, then the next tooth lands on the other stone and locks again. Half a tooth moved. The whole thing repeats on the return swing.", focus: ["escape-wheel", "pallet-fork"], highlight: ["exit-pallet", "escape-wheel"], time: [0.32, 0.5] },
    { title: "Free swing", say: "The rest of the time the balance swings detached, held only by the hairspring. That freedom is why a good watch keeps time within a few seconds a day.", focus: ["balance"], highlight: ["hairspring", "balance-rim"], loop: true },
    { title: "Apart", say: "Exploded: the escape wheel, the pallet fork with its two rubies, and the balance with its hairspring and impulse roller.", focus: ["lever-escapement"], explode: 1, time: 0.1 },
  ];
  return scene({ id: "watch-escapement", title: "Swiss lever escapement", parentModel: "watch-train", units: "schematic", summary: "Escape wheel, pallet fork and balance: how a watch counts time, slowed right down.", camera: { position: [0, -6, 22], target: [0, 5, 0] }, cycle: { seconds: 3, label: "beat", scale: 2 }, parts, steps });
}

// ---- 3. Graphics card --------------------------------------------------------------

function gpuCard(): Scene {
  const fan = (n: number, x: number): Part[] => [
    { id: `fan-${n}`, name: `Fan ${n}`, parent: "cooler", kind: "assembly", position: [x, 2.65, 0], anim: [{ type: "rotate", axis: [0, 1, 0], turns: n % 2 ? 3 : -3 }], function: "Pulls air down through the fins.", specs: { Diameter: "≈90 mm", Speed: "≈1,500 rpm under load" } },
    { id: `fan-${n}-hub`, name: "Hub (motor)", parent: `fan-${n}`, kind: "subpart", geometry: { type: "cylinder", radius: 1.3, height: 0.5 }, color: "#222", rough: 0.8 },
    ...Array.from({ length: 9 }, (_, b): Part => ({ id: `fan-${n}-blade-${b}`, name: "Blade", parent: `fan-${n}`, kind: "subpart", geometry: { type: "box", size: [2.9, 0.06, 1.1] }, position: [2.75 * Math.cos((b * 40 * Math.PI) / 180), 0, -2.75 * Math.sin((b * 40 * Math.PI) / 180)], rotation: [18, b * 40, 0], color: "#2c3330", rough: 0.7 })),
  ];
  const parts: Part[] = [
    { id: "card", name: "Graphics card (RX 6700 XT class)", kind: "system", function: "A computer on a board, built to do thousands of small calculations at once: pixels, triangles, AI maths.", specs: { "Compute units": "40", "Stream processors": "2,560", VRAM: "12 GB GDDR6, 192-bit", "Board power": "230 W" } },
    { id: "pcb", name: "Printed circuit board", parent: "card", kind: "part", geometry: { type: "box", size: [26, 0.16, 11] }, color: C.pcb, rough: 0.7, function: "Twelve layers of copper wiring connecting the chip, memory and power stages.", material: "FR-4 glass-epoxy, 12 copper layers" },
    { id: "gpu-package", name: "GPU package", parent: "card", kind: "assembly", position: [-2.5, 0.2, -0.3], function: "The chip on its substrate: thousands of tiny solder balls connect it to the board.", detail: "gpu-die", connects: ["vram", "vrm", "pcie"], explode: [0, 3, 0] },
    { id: "substrate", name: "Package substrate", parent: "gpu-package", kind: "part", geometry: { type: "box", size: [4.5, 0.18, 4.5] }, color: "#2b5a3c", function: "A tiny circuit board that fans the die's microscopic bumps out to board-sized solder balls." },
    { id: "die", name: "GPU die (Navi 22)", parent: "gpu-package", kind: "part", geometry: { type: "box", size: [2.2, 0.1, 1.6] }, position: [0, 0.14, 0], color: C.silicon, metal: 0.4, rough: 0.2, anim: [{ type: "glow", windows: [[0.15, 0.55]], color: C.green }], function: "The silicon itself: 17.2 billion transistors on 7 nm. Open it to see the blocks inside.", material: "Silicon, TSMC N7", detail: "gpu-die", specs: { Area: "335 mm²", Transistors: "17.2 billion" } },
    { id: "vram", name: "Video memory (GDDR6)", parent: "card", kind: "assembly", function: "Six 2 GB chips around the GPU, each on its own 32-bit channel: 384 GB/s together.", connects: ["gpu-package"], explode: [0, 2, 0], specs: { Speed: "16 Gbps per pin", Bandwidth: "384 GB/s" } },
    ...[[-6.5, -2.6], [-6.5, 2.0], [1.5, -2.6], [1.5, 2.0], [-4.2, 3.7], [-0.8, 3.7]].map(([x, z2], i): Part => ({ id: `vram-${i + 1}`, name: `GDDR6 chip ${i + 1}`, parent: "vram", kind: "part", geometry: { type: "box", size: [1.4, 0.12, 1.2] }, position: [x, 0.14, z2], color: C.chip, anim: [{ type: "glow", windows: [[0.3, 0.6]], color: C.blue }], function: "2 GB of fast DRAM on a 32-bit link to one of the GPU's memory controllers.", material: "DRAM die in FBGA package" })),
    { id: "vrm", name: "Power delivery (VRM)", parent: "card", kind: "assembly", function: "Turns 12 V from the PSU into about 1 V at up to 200 A for the chip, in many phases that take turns.", connects: ["power-connectors", "gpu-package"], explode: [0, 2, 0] },
    { id: "chokes", name: "Chokes (inductors)", parent: "vrm", kind: "part", geometry: { type: "box", size: [0.9, 0.7, 0.9] }, position: [5.0, 0.43, -3.6], repeat: { count: 8, offset: [1.05, 0, 0] }, color: "#3b3f3d", function: "Smooth the pulsed current from each phase into steady power.", material: "Ferrite core, copper winding" },
    { id: "mosfets", name: "Power stages (MOSFETs)", parent: "vrm", kind: "part", geometry: { type: "box", size: [0.7, 0.12, 0.6] }, position: [5.0, 0.14, -2.5], repeat: { count: 8, offset: [1.05, 0, 0] }, color: C.chip, anim: [{ type: "glow", windows: [[0, 0.5], [0.5, 1]], color: C.amber }], function: "Switch on and off about 500,000 times a second to step 12 V down to ~1 V." },
    { id: "capacitors", name: "Capacitors", parent: "vrm", kind: "part", geometry: { type: "cylinder", radius: 0.3, height: 0.8 }, position: [5.0, 0.48, -1.4], repeat: { count: 8, offset: [1.05, 0, 0] }, color: "#5a6a7a", metal: 0.6, function: "Little reservoirs that cover sudden jumps in load." },
    { id: "power-connectors", name: "8-pin + 6-pin power", parent: "card", kind: "part", geometry: { type: "box", size: [2.1, 1.2, 0.9] }, position: [10.5, 0.7, -4.6], repeat: { count: 2, offset: [-2.4, 0, 0] }, color: "#111", function: "Bring up to 225 W from the power supply (plus 75 W from the slot).", connects: ["vrm"], explode: [0, 2, -2] },
    { id: "pcie", name: "PCIe 4.0 ×16 connector", parent: "card", kind: "part", geometry: { type: "box", size: [8.9, 0.16, 1.0] }, position: [-4.5, 0, 6.0], color: C.gold, metal: 0.9, anim: [{ type: "glow", windows: [[0, 0.22], [0.75, 1.0]], color: C.green }], function: "The gold fingers that plug into the motherboard: commands and data in, results out.", specs: { Bandwidth: "≈32 GB/s each way" }, explode: [0, 0, 3] },
    { id: "bracket", name: "I/O bracket and display outputs", parent: "card", kind: "part", geometry: { type: "box", size: [0.15, 3.2, 11] }, position: [-13.1, 1.4, 0], color: C.steel, metal: 0.8, anim: [{ type: "glow", windows: [[0.65, 0.9]], color: C.green }], function: "Three DisplayPort and one HDMI: finished frames leave here for the monitor.", explode: [-4, 0, 0] },
    { id: "cooler", name: "Cooler", parent: "card", kind: "assembly", function: "Carries about 230 W of heat away from a chip the size of a fingernail.", connects: ["gpu-package", "vram", "vrm"], explode: [0, 9, 0] },
    { id: "cold-plate", name: "Copper cold plate", parent: "cooler", kind: "part", geometry: { type: "box", size: [4.2, 0.35, 4.2] }, position: [-2.5, 0.55, -0.3], color: C.copper, metal: 0.9, rough: 0.3, function: "Sits on the die through thermal paste and soaks up its heat.", material: "Nickel-plated copper" },
    { id: "heatpipes", name: "Heat pipes", parent: "cooler", kind: "part", geometry: { type: "cylinder", radius: 0.3, height: 22 }, rotation: [0, 0, 90], position: [0, 0.95, -1.8], repeat: { count: 5, offset: [0, 0, 0.8] }, color: C.copper, metal: 0.9, function: "Sealed copper tubes with a little water inside: it boils at the hot end and condenses at the fins, moving heat far faster than solid copper.", material: "Copper, sintered wick" },
    { id: "fins", name: "Fin stack", parent: "cooler", kind: "part", geometry: { type: "box", size: [0.08, 1.2, 9.6] }, position: [-12, 1.35, 0], repeat: { count: 60, offset: [0.4, 0, 0] }, color: C.alu, metal: 0.7, opacity: 0.8, function: "Dozens of thin aluminium plates: a big surface for the air to take the heat.", material: "Aluminium" },
    { id: "shroud", name: "Shroud", parent: "cooler", kind: "part", geometry: { type: "box", size: [26, 0.2, 11] }, position: [0, 3.1, 0], color: "#1b1f1d", opacity: 0.25, function: "Guides the airflow and holds the fans.", explode: [0, 4, 0] },
    ...fan(1, -7.5), ...fan(2, 0), ...fan(3, 7.5),
    { id: "bracket-screws", name: "GPU mounting screws (4)", parent: "card", kind: "part", geometry: { type: "bolt", radius: 0.15, length: 0.75, head: 0.14 }, rotation: [180, 0, 0], position: [-5.0, -0.47, -2.8], repeat: { count: 2, offset: [5.0, 0, 0], count2: 2, offset2: [0, 0, 5.0] }, color: C.dark, finish: "dark-steel", function: "Spring-loaded screws through an X-shaped bracket on the back, pulling the cooler's cold plate down onto the die with an even, set pressure.", material: "Steel, black oxide", connects: ["backplate", "cold-plate", "pcb"], explode: [0, -6, 0] },
    { id: "backplate", name: "Backplate", parent: "card", kind: "part", geometry: { type: "box", size: [26, 0.12, 11] }, position: [0, -0.4, 0], color: "#202523", opacity: 0.5, metal: 0.6, function: "Stiffens the board and spreads a bit of heat from the back of the memory.", explode: [0, -4, 0] },
  ];
  const steps: Step[] = [
    { title: "The whole card", say: "A graphics card is a small computer of its own: one big chip, its own memory, its own power supply and a large cooler to keep it all alive.", focus: ["card"], loop: true, stat: { value: "2,560", label: "stream processors working in parallel" } },
    { title: "Off with the cooler", say: "Lift the cooler off and you see the board. In the middle sits the GPU package, ringed by six memory chips, with the power stages lined up to the right.", focus: ["pcb"], hide: ["cooler"], highlight: ["gpu-package", "vram", "vrm"] },
    { title: "Work comes in", say: "Work arrives from the CPU over the PCI Express fingers at the bottom edge: commands, textures and geometry.", focus: ["pcie", "gpu-package"], hide: ["cooler"], highlight: ["pcie"], time: [0, 0.2], stat: { value: "32", unit: "GB/s", label: "PCIe 4.0 ×16, each way" } },
    { title: "The chip and its memory", say: "The chip pulls what it needs from the six memory chips, each on its own 32-bit lane, and thousands of small cores chew through it at once.", focus: ["gpu-package", "vram"], hide: ["cooler"], highlight: ["die", "vram"], time: [0.2, 0.6], stat: { value: "384", unit: "GB/s", label: "memory bandwidth" } },
    { title: "Power", say: "To do that, the chip draws over two hundred amps at about one volt. The power stages switch half a million times a second to make it.", focus: ["vrm"], hide: ["cooler"], highlight: ["mosfets", "chokes", "power-connectors"], loop: true, stat: { value: "≈200", unit: "A", label: "into the GPU core" } },
    { title: "Heat out", say: "All that power ends up as heat. The copper plate soaks it up, heat pipes carry it to the fins, and the fans blow it away.", focus: ["cooler"], highlight: ["cold-plate", "heatpipes", "fins"], xray: true, loop: true, stat: { value: "230", unit: "W", label: "of heat to move" } },
    { title: "Pictures out", say: "Finished frames leave through the display outputs on the bracket. To see how the chip itself is organised, open the GPU die.", focus: ["bracket", "die"], highlight: ["bracket", "die"], xray: false, time: [0.6, 0.9] },
    { title: "Exploded", say: "Everything apart: backplate, board, chip, memory, power, heat pipes, fins, shroud and fans.", focus: ["card"], explode: 1, time: 0.4 },
  ];
  return scene({
    id: "gpu-card", title: "Graphics card", units: "1 unit = 1 cm",
    summary: "An RX 6700 XT class graphics card: board, GPU, memory, power delivery and cooler. Conceptual layout.",
    camera: { position: [18, 20, 26], target: [0, 1, 0] },
    cycle: { seconds: 5, label: "frame", scale: 1 },
    parts, steps,
    sources: ["AMD RDNA 2 Instruction Set / whitepaper", "AMD Radeon RX 6700 XT specifications"],
  });
}

// ---- 3b. The GPU die ---------------------------------------------------------------

function gpuDie(): Scene {
  const parts: Part[] = [
    { id: "navi22", name: "Navi 22 die (conceptual floorplan)", kind: "assembly", function: "The chip: a front end that hands out work, two shader engines full of compute units, caches, and memory controllers round the edge.", specs: { "Shader engines": "2", "WGPs": "20 (40 CUs)", "L2": "3 MB", "Infinity Cache": "96 MB" } },
    { id: "silicon", name: "Silicon", parent: "navi22", kind: "part", geometry: { type: "box", size: [22, 0.3, 16] }, position: [0, -0.2, 0], color: "#18211d", function: "The die itself, about 18 × 18.6 mm in reality." },
    { id: "command-processor", name: "Command processor", parent: "navi22", kind: "part", geometry: { type: "box", size: [3, 0.5, 2.2] }, position: [0, 0.25, -6.4], color: "#2f6f5a", anim: [{ type: "glow", windows: [[0, 0.16]], color: C.green }], function: "Reads the command list the driver wrote, and turns it into work for the rest of the chip.", connects: ["geometry-processor", "shader-engine-1", "shader-engine-2"] },
    { id: "geometry-processor", name: "Geometry processor", parent: "navi22", kind: "part", geometry: { type: "box", size: [3, 0.5, 1.6] }, position: [0, 0.25, -4.4], color: "#2f6f5a", anim: [{ type: "glow", windows: [[0.08, 0.22]], color: C.green }], function: "Sorts triangles and splits draw work between the two shader engines." },
    ...[1, 2].flatMap((se): Part[] => {
      const x = se === 1 ? -5.6 : 5.6;
      return [
        { id: `shader-engine-${se}`, name: `Shader engine ${se}`, parent: "navi22", kind: "assembly", position: [x, 0, 0.6], function: "Half the chip's compute: its own rasteriser, render back-ends and two shader arrays of five WGPs each.", explode: [se === 1 ? -3 : 3, 0, 0] },
        { id: `raster-${se}`, name: "Rasteriser and primitive unit", parent: `shader-engine-${se}`, kind: "part", geometry: { type: "box", size: [8.6, 0.4, 0.9] }, position: [0, 0.2, -3.4], color: "#3c5f73", anim: [{ type: "glow", windows: [[0.16, 0.3]], color: C.blue }], function: "Turns triangles into the pixels they cover, so shaders know what to work on." },
        ...[0, 1].flatMap((arr): Part[] => Array.from({ length: 5 }, (_, w): Part => ({
          id: `wgp-${se}-${arr}-${w}`, name: `WGP ${se}.${arr}.${w} (2 compute units)`, parent: `shader-engine-${se}`, kind: "part", geometry: { type: "box", size: [1.5, 0.45, 2.3] },
          position: [-3.6 + w * 1.8, 0.22, -1.6 + arr * 2.8], color: "#4b7d63",
          anim: [{ type: "glow", windows: [[0.25 + 0.01 * (w + arr * 5), 0.6 + 0.01 * w]], color: C.green }],
          function: "A workgroup processor: two compute units sharing an instruction cache and local data share. This is where shader code runs.",
          detail: "gpu-wgp", specs: { "Stream processors": "128", "Peak": "≈0.6 TFLOPS FP32 at 2.4 GHz" },
        }))),
        { id: `rb-${se}`, name: "Render back-ends", parent: `shader-engine-${se}`, kind: "part", geometry: { type: "box", size: [8.6, 0.4, 0.8] }, position: [0, 0.2, 3.4], color: "#3c5f73", anim: [{ type: "glow", windows: [[0.58, 0.72]], color: C.blue }], function: "Blend, depth-test and write the finished pixels." },
        { id: `l1-${se}`, name: "Graphics L1 caches", parent: `shader-engine-${se}`, kind: "part", geometry: { type: "box", size: [8.6, 0.35, 0.5] }, position: [0, 0.18, 2.6], color: "#6c6a3c", function: "A shared cache per shader array, between the compute units and L2." },
      ];
    }),
    { id: "l2", name: "L2 cache (3 MB)", parent: "navi22", kind: "part", geometry: { type: "box", size: [2.2, 0.45, 7] }, position: [0, 0.22, 0.6], color: "#7a733f", anim: [{ type: "glow", windows: [[0.35, 0.65]], color: C.amber }], function: "The shared cache every compute unit reads and writes through.", connects: ["infinity-cache", "shader-engine-1", "shader-engine-2"] },
    { id: "infinity-cache", name: "Infinity Cache (96 MB)", parent: "navi22", kind: "part", geometry: { type: "box", size: [21, 0.4, 1.2] }, position: [0, 0.2, 5.4], color: "#8a7a3a", anim: [{ type: "glow", windows: [[0.4, 0.68]], color: C.amber }], function: "A big last-level cache that catches most memory traffic before it has to go out to GDDR6, so a narrower 192-bit bus is enough.", specs: { "Effective bandwidth": "up to ≈1.6 TB/s" } },
    { id: "memory-phy", name: "GDDR6 controllers and PHYs (6 × 32-bit)", parent: "navi22", kind: "part", geometry: { type: "box", size: [1.0, 0.4, 2.2] }, position: [-10.4, 0.2, -5.4], repeat: { count: 3, offset: [0, 0, 3.6], count2: 2, offset2: [20.8, 0, 0] }, color: "#2b4c6f", anim: [{ type: "glow", windows: [[0.45, 0.62]], color: C.blue }], function: "Each drives one GDDR6 chip at 16 Gbps per pin.", connects: ["infinity-cache"] },
    { id: "pcie-phy", name: "PCIe 4.0 interface", parent: "navi22", kind: "part", geometry: { type: "box", size: [5, 0.4, 1.1] }, position: [-6, 0.2, -7.2], color: "#5a3f6f", anim: [{ type: "glow", windows: [[0, 0.1], [0.85, 1]], color: C.green }], function: "The link to the CPU." },
    { id: "display-media", name: "Display and media engines", parent: "navi22", kind: "part", geometry: { type: "box", size: [5, 0.4, 1.1] }, position: [6, 0.2, -7.2], color: "#5a3f6f", anim: [{ type: "glow", windows: [[0.78, 0.95]], color: C.green }], function: "Scan finished frames out to the monitor and encode or decode video." },
  ];
  const steps: Step[] = [
    { title: "Inside the chip", say: "This is a floor plan of the chip, not to scale. Work comes in at the top, the two big blocks on the sides do the maths, and caches and memory controllers sit round the edges.", focus: ["navi22"], loop: true, stat: { value: "17.2", unit: "bn", label: "transistors" } },
    { title: "The front end", say: "The command processor reads the driver's instructions and the geometry processor splits the triangles between the two shader engines.", focus: ["command-processor", "geometry-processor"], highlight: ["command-processor", "geometry-processor"], time: [0, 0.22] },
    { title: "Rasterising", say: "Each shader engine's rasteriser works out which pixels every triangle covers. Each of those pixels becomes a small job for a shader.", focus: ["shader-engine-1"], highlight: ["raster-1", "raster-2"], time: [0.15, 0.3] },
    { title: "Twenty WGPs", say: "Those jobs go to the twenty workgroup processors, ten per engine. Each one holds two compute units and runs thousands of threads at a time. Open one to go deeper.", focus: ["shader-engine-1", "shader-engine-2"], highlight: ["shader-engine-1", "shader-engine-2"], time: [0.25, 0.6], stat: { value: "40", label: "compute units, 64 lanes each" } },
    { title: "Caches and memory", say: "Data flows through L2 and the 96 megabyte Infinity Cache. Only misses go out to the six memory controllers on the edge, which is how a 192-bit bus keeps up.", focus: ["l2", "infinity-cache"], highlight: ["l2", "infinity-cache", "memory-phy"], time: [0.35, 0.68], stat: { value: "96", unit: "MB", label: "Infinity Cache" } },
    { title: "Out to the screen", say: "Render back-ends write the finished pixels, and the display engine sends the frame out to the monitor.", focus: ["display-media", "rb-1"], highlight: ["rb-1", "rb-2", "display-media"], time: [0.58, 0.95] },
  ];
  return scene({ id: "gpu-die", title: "GPU die (Navi 22)", parentModel: "gpu-card", units: "schematic floorplan", summary: "The blocks inside an RDNA 2 GPU chip and the path a frame takes through them.", camera: { position: [0, 22, 17], target: [0, 0, 0] }, cycle: { seconds: 5, label: "frame", scale: 1 }, parts, steps, sources: ["AMD RDNA 2 whitepaper", "AMD RX 6700 XT specifications"] });
}

// ---- 3c. One workgroup processor ---------------------------------------------------

function gpuWgp(): Scene {
  const lanes = (id: string, simd: string, x: number, z2: number, delay: number): Part => ({
    id, name: "32 lanes (ALUs)", parent: simd, kind: "subpart", geometry: { type: "box", size: [0.3, 0.3, 0.3] },
    position: [x - 1.05, 0.35, z2 - 0.45], repeat: { count: 8, offset: [0.3, 0, 0], count2: 4, offset2: [0, 0, 0.3] }, color: "#4f8f6a",
    anim: [{ type: "glow", windows: [[0.35 + delay, 0.6 + delay]], color: C.green }],
    function: "Thirty-two arithmetic lanes that all run the same instruction on different data (one wave32).", specs: { "FP32 per clock": "32 fused multiply-adds" },
  });
  const parts: Part[] = [
    { id: "wgp", name: "Workgroup processor (RDNA 2)", kind: "assembly", function: "Two compute units that share an instruction cache, scalar cache and 128 KB local data share. Conceptual, not to scale.", specs: { SIMD32: "4", "Vector registers": "4 × 128 KB", LDS: "128 KB" } },
    { id: "icache", name: "Instruction cache", parent: "wgp", kind: "part", geometry: { type: "box", size: [8, 0.4, 0.9] }, position: [0, 0.2, -5], color: "#5a3f6f", anim: [{ type: "glow", windows: [[0, 0.15]], color: C.green }], function: "Holds the shader program both compute units run." },
    { id: "scache", name: "Scalar data cache", parent: "wgp", kind: "part", geometry: { type: "box", size: [8, 0.4, 0.7] }, position: [0, 0.2, -4], color: "#5a3f6f", function: "Constants and addresses that are the same for every lane." },
    ...[1, 2].flatMap((cu): Part[] => {
      const cx = cu === 1 ? -2.4 : 2.4;
      return [
        { id: `cu-${cu}`, name: `Compute unit ${cu}`, parent: "wgp", kind: "assembly", position: [cx, 0, 0], function: "Two SIMD32 units, a scalar unit, texture and ray units, and its own L0 cache.", explode: [cu === 1 ? -2.5 : 2.5, 0, 0] },
        ...[1, 2].flatMap((sd): Part[] => {
          const z2 = sd === 1 ? -1.8 : 0.6;
          const id = `simd-${cu}-${sd}`;
          return [
            { id, name: `SIMD32 ${sd}`, parent: `cu-${cu}`, kind: "part", function: "A vector unit: one instruction drives 32 lanes at once.", explode: [0, 1.2 * sd, 0] },
            { id: `${id}-scheduler`, name: "Wave scheduler", parent: id, kind: "subpart", geometry: { type: "box", size: [2.4, 0.35, 0.35] }, position: [0, 0.18, z2 - 1.0], color: "#2f6f5a", anim: [{ type: "glow", windows: [[0.12, 0.3]], color: C.green }], function: "Keeps up to 16 waves in flight and issues one instruction per clock from whichever is ready, hiding memory waits." },
            { id: `${id}-vgpr`, name: "Vector register file (128 KB)", parent: id, kind: "subpart", geometry: { type: "box", size: [0.6, 0.5, 1.4] }, position: [1.5, 0.25, z2], color: "#7a733f", anim: [{ type: "glow", windows: [[0.25, 0.4], [0.6, 0.72]], color: C.amber }], function: "Each lane's private registers; operands are read from here and results written back." },
            lanes(`${id}-lanes`, id, 0, z2, (sd - 1) * 0.03 + (cu - 1) * 0.02),
          ];
        }),
        { id: `scalar-${cu}`, name: "Scalar unit and SGPRs", parent: `cu-${cu}`, kind: "part", geometry: { type: "box", size: [2.4, 0.35, 0.5] }, position: [0, 0.18, 2.2], color: "#3c5f73", function: "Handles the maths that's identical across the wave (loop counters, addresses) once instead of 32 times." },
        { id: `tex-${cu}`, name: "Texture units (4) and L0 cache", parent: `cu-${cu}`, kind: "part", geometry: { type: "box", size: [2.4, 0.35, 0.6] }, position: [0, 0.18, 3.0], color: "#2b4c6f", anim: [{ type: "glow", windows: [[0.4, 0.55]], color: C.blue }], function: "Fetch and filter texture samples and buffer data; the 16 KB L0 is the first cache stop." },
        { id: `ray-${cu}`, name: "Ray accelerator", parent: `cu-${cu}`, kind: "part", geometry: { type: "box", size: [2.4, 0.35, 0.5] }, position: [0, 0.18, 3.75], color: "#6f3f4f", function: "Fixed-function hardware that tests rays against boxes and triangles for ray tracing." },
      ];
    }),
    { id: "lds", name: "Local data share (128 KB)", parent: "wgp", kind: "part", geometry: { type: "box", size: [0.9, 0.45, 6.6] }, position: [0, 0.22, 0.6], color: "#8a7a3a", anim: [{ type: "glow", windows: [[0.55, 0.7]], color: C.amber }], function: "Fast scratch memory shared by every thread in a workgroup, so threads can trade results without going out to memory.", connects: ["cu-1", "cu-2"] },
    { id: "base", name: "WGP outline", parent: "wgp", kind: "part", geometry: { type: "box", size: [10, 0.15, 11] }, position: [0, -0.1, -0.4], color: "#18211d", function: "One of twenty on the die." },
  ];
  const steps: Step[] = [
    { title: "One workgroup processor", say: "This is one of the twenty workgroup processors. Two compute units sit side by side and share the instruction cache at the top and the local data share in the middle.", focus: ["wgp"], loop: true },
    { title: "A wave is scheduled", say: "Shader threads travel in groups of thirty-two called waves. Each SIMD's scheduler picks a wave that's ready and issues its next instruction.", focus: ["simd-1-1"], highlight: ["simd-1-1-scheduler", "icache"], time: [0, 0.3] },
    { title: "Operands", say: "Each lane reads its own values from the vector register file, a hundred and twenty eight kilobytes per SIMD, bigger than many CPUs' whole L1 cache.", focus: ["simd-1-1"], highlight: ["simd-1-1-vgpr"], time: [0.25, 0.4], stat: { value: "128", unit: "KB", label: "registers per SIMD" } },
    { title: "Thirty-two at once", say: "Then all thirty-two lanes execute the same instruction on different pixels at the same time. Multiply by four SIMDs and twenty WGPs and that's 2,560 lanes on the chip.", focus: ["cu-1", "cu-2"], highlight: ["simd-1-1-lanes", "simd-1-2-lanes", "simd-2-1-lanes", "simd-2-2-lanes"], time: [0.33, 0.65], stat: { value: "2,560", label: "lanes on the whole chip" } },
    { title: "Memory and sharing", say: "Loads go through the texture units and the L0 cache; threads in a workgroup swap data through the local data share. While one wave waits on memory, the scheduler just runs another.", focus: ["wgp"], highlight: ["tex-1", "tex-2", "lds"], time: [0.4, 0.72] },
    { title: "Apart", say: "Exploded into its compute units and SIMDs. Each little cube in a grid is one lane.", focus: ["wgp"], explode: 1, time: 0.45 },
  ];
  return scene({ id: "gpu-wgp", title: "Workgroup processor (RDNA 2)", parentModel: "gpu-die", units: "schematic", summary: "Two compute units, four SIMD32 units, registers, caches and the local data share.", camera: { position: [0, 13, 12], target: [0, 0, 0] }, cycle: { seconds: 4, label: "instruction", scale: 1 }, parts, steps, sources: ["AMD RDNA 2 Instruction Set Architecture reference", "AMD RDNA whitepaper"] });
}

// ---- Catalogue ---------------------------------------------------------------------

const BUILDERS: Record<string, () => Scene> = {
  "engine-4stroke": engine,
  "engine-piston": piston,
  "watch-train": watch,
  "watch-escapement": escapement,
  "gpu-card": gpuCard,
  "gpu-die": gpuDie,
  "gpu-wgp": gpuWgp,
};

/** The three starting points shown in the library (the rest are reached by drilling down). */
export const FEATURED = ["engine-4stroke", "watch-train", "gpu-card"] as const;

export function builtinIds(): string[] { return Object.keys(BUILDERS); }

export function builtin(id: string): Scene | null {
  const b = BUILDERS[id];
  return b ? b() : null;
}

export function builtinList(): { id: string; title: string; summary?: string; parts: number; steps: number; featured: boolean; parentModel?: string }[] {
  return Object.keys(BUILDERS).map((id) => {
    const s = BUILDERS[id]();
    return { id, title: s.title, summary: s.summary, parts: s.parts.length, steps: s.steps.length, featured: (FEATURED as readonly string[]).includes(id), parentModel: s.parentModel };
  });
}
