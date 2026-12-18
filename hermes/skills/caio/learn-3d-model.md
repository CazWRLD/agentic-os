---
name: learn-3d-model
description: Show how something physical works as an interactive 3D model in the Learning Station (explode, cut open, click parts, narrated walkthrough), opening a built-in or writing a new model from chat.
version: 1.1.0
trigger:
  - "show me how it works in 3D"
  - "3D model of"
  - "take apart"
  - "exploded view"
  - "how does a … work, in 3D"
  - "open the engine model"
  - "go deeper on that part"
integrations:
  - learning-station-3d
inputs:
  - name: topic
    description: The machine, device, organ or system to model, or the id of a saved/built-in model
    required: true
output_artifact: "a model3d block in the reply (saved to ~/.hermes/agentic-os/models/<id>.json when opened)"
frequency: on-demand
pack: caio
---

## When to run

The user wants to *see* how something works: an engine, a watch, a GPU, a heart, a jet turbine, a lock. A 3D model they can turn, explode and cut open teaches the mechanism better than paragraphs.

## What you'll get

The model opens in the Learning Station's 3D view beside the chat. The user can orbit and zoom, explode it with a slider, cut it with a section plane, X-ray it, hide or isolate parts, click any part for its function, material and connections, drill into deeper models, and play your step-by-step walkthrough, which you narrate aloud.

## Steps

1. Built-in models open instantly. Reply with a short sentence and:
   ````
   ```model3d
   {"open": "engine-4stroke"}
   ```
   ````
   Built-ins: `engine-4stroke` (→ `engine-piston`), `watch-train` (→ `watch-escapement`), `gpu-card` (→ `gpu-die` → `gpu-wgp`). Saved models open the same way by id.
2. For anything else, research the real mechanism first (names, materials, ratios, sequence), then write the whole model as JSON in one `model3d` block. Keep it valid JSON with no comments.
3. Structure it as a hierarchy: one `system` part at the top, `assembly` groups under it, then `part` and `subpart`. Children are positioned relative to their parent, so moving assemblies carry their pieces. A part with no geometry is a group.
4. Give every meaningful part `function` (plain words), `material`, `connects` (ids of what it touches) and a few `specs`. Aim for 30–120 parts: the quality bar below is what makes a model look real instead of like a diagram.
5. Add motion where it explains something, with one `cycle` (t = 0..1) for the whole model, and 5–9 `steps` that teach in order. Each step's `say` is one or two spoken sentences, because you narrate them. Use `stat` for the one number that matters in that step.
6. Give parts that deserve a closer look `"detail": "<deeper-id>"`. When the user asks to go deeper (the app sends that request), build the deeper model with `"id": "<deeper-id>"` and `"parentModel": "<this id>"`.
7. Very large models: write the JSON to `~/.hermes/agentic-os/models/<id>.json` with your file tools, then reply with `{"open": "<id>"}`.
8. GLB files: the user can import a `.glb` from the 3D view's Library. Each named node becomes a clickable part. Files split into named parts (for example in Blender) explode and label per part. Text-to-3D tools return one fused mesh, so they don't explode.

## Quality bar

A model should look like a photo of the real thing taken apart, not a stack of blocks. Before you write the block, check:

- **Real outlines.** Anything round that changes diameter along its length (pistons, valves, nozzles, shafts with shoulders, bottles, bearings, bones, the heart's chambers, a turbine spinner) is a `lathe` from its true side profile. Anything flat with a shape (connecting rods, brackets, housings, covers, circuit boards, fan blades, wings, leaves, teeth of a key) is an `extrude` of its real outline, with its holes cut. Boxes and cylinders are for parts that really are boxes and cylinders.
- **Things that connect show how.** Hoses, wires, cables, fuel and brake lines, belts' free runs, blood vessels and nerves are `sweep`s routed between the parts they join, not straight sticks. Fasteners are `bolt`s and `hex` nuts where the real part has them.
- **True proportions.** Get the real dimensions first (bore, stroke, diameters, thicknesses) and pick `units` so they fit. Wrong proportions read as a toy faster than missing detail.
- **Layers and finish.** Split what is really separate (a liner inside a block, a gasket between head and block, a bearing shell in a rod eye) so explode and section views reveal it. Name materials precisely ("Forged 2618 aluminium", "Case-hardened 16MnCr5 steel") so the Studio look picks the right finish; use `opacity` for housings that would hide the mechanism.
- **Smooth where it's smooth.** Profiles need enough points on curves (6–12 per curve); `round` softens corners; `segments` (up to 128) makes large lathes perfectly round.

## Format reference (darkhorse.model/1)

```json
{
  "format": "darkhorse.model/1",
  "id": "kebab-case-id",
  "title": "Human title",
  "summary": "One or two sentences.",
  "parentModel": "optional id this is a closer look at",
  "units": "1 unit = 10 mm",
  "camera": { "position": [30, 20, 40], "target": [0, 10, 0] },
  "cycle": { "seconds": 4, "label": "crank", "scale": 720 },
  "parts": [
    { "id": "engine", "name": "Engine", "kind": "system", "function": "…" },
    { "id": "crankshaft", "name": "Crankshaft", "parent": "engine", "kind": "assembly",
      "anim": [{ "type": "rotate", "axis": [0, 0, 1], "turns": 2 }],
      "function": "…", "material": "Forged steel", "connects": ["connecting-rod"], "specs": { "Stroke": "86 mm" },
      "detail": "crankshaft-detail" },
    { "id": "crank-pin", "name": "Crank pin", "parent": "crankshaft",
      "geometry": { "type": "cylinder", "radius": 2.2, "height": 2.6 }, "rotation": [90, 0, 0], "position": [0, 4.3, 0],
      "color": "#8d9c95", "metal": 0.9, "rough": 0.2 }
  ],
  "steps": [
    { "title": "Intake", "say": "The piston moves down and pulls in fresh air and fuel.",
      "focus": ["piston"], "highlight": ["intake-valve"], "section": { "axis": "z", "offset": 0 },
      "time": [0, 0.25], "stat": { "value": "0–180", "unit": "°", "label": "intake valve open" } }
  ]
}
```

- y is up. `rotation` is degrees, applied as yaw (y), then pitch (x), then roll (z).
- Geometry: `box{size,radius?}` (edges are rounded automatically; `radius` sets how much, e.g. bigger for castings), `cylinder{radius,height,radiusTop?}` (along y), `tube{outer,inner,height}` (along y), `sphere{radius}`, `cone{radius,height}`, `torus{radius,tube,arc?}` and `gear{teeth,radius,thickness,toothDepth?,bore?,spokes?}` (both in the x-y plane, axis along z; `spokes` cuts the windows of a spoked wheel), `bolt{radius,length,head?,thread?}` (hex-head bolt along y: head from y=0 up, threaded shank down to -length; `head: 0` is a threaded stud), `hex{radius,height,bore?}` (hex nut or hex body along y), `capsule{radius,length}`, `helix{radius,pitch,turns,wire}` (coil along y), `spiral{inner,outer,turns,wire}` (flat, x-y plane), `glb{src}` (a file in the models folder or an https link).
- Real-outline shapes (use these for most visible parts):
  - `lathe{profile:[[r,y],…],segments?,round?,arc?}`: the side profile, radius `r` from the axis and height `y`, listed bottom to top, spun about y. Start and end on the axis (`r = 0`) for a solid; keep the profile off the axis for a hollow part (go up the outside, back down the inside). `arc` < 360 leaves a cut-away wedge.
  - `extrude{shape:[[x,y],…],depth,holes?:[[[x,y],…],…],round?,bevel?}`: an outline in the x-y plane pushed `depth` along z, centred. `holes` are outlines inside it. Corners get a small radius automatically (`round` sets it) and the faces a small `bevel`.
  - `sweep{points:[[x,y,z],…],radius,radiusEnd?,closed?}`: a smooth tube through the points (in the part's own space), with rounded ends. `radiusEnd` tapers it (vessels, horns); `closed` makes a loop.
- `repeat: {count, offset, count2?, offset2?}` copies a shape in a row or grid (fins, cores, teeth).
- Surfaces: the default Studio look renders real finishes (measured metal colours, brushed/turned/cast grain, perlage, PCB traces, soft shadows, glow bloom). Each part's finish comes from `finish` if set, else its `material` text (the first material named wins, so write "Forged 2618 aluminium", not "Forged"), else a palette `color`, else the nearest parent's material. Finishes: `steel`, `polished-steel`, `dark-steel`, `blued-steel`, `cast-iron`, `aluminium`, `cast-aluminium`, `anodised`, `brass`, `gilded`, `rhodium`, `gold`, `copper`, `nickel-copper`, `bronze`, `ruby`, `glass`, `silicon`, `package`, `pcb`, `rubber`, `ceramic`, `plastic`, `paint`. Plastics, paints and anodised parts keep their own `color`; give signal paths and diagram blocks a colour and no material so they stay as drawn. M switches to the flat Schematic look.
- Motion over the cycle: `rotate{axis,turns,phase?}`, `tick{axis,turns,steps}` (stepped, like an escape wheel), `oscillate{axis,amplitude°,count}`, `slide{axis,amplitude,count}`, `piston{axis,r,l,turns}` and `rod{axis,pivot,r,l,turns}` (exact slider-crank, put the rod's origin at the wrist pin), `lift{axis,lift,windows:[[a,b]]}` (cams, valves), `glow{windows,color,fade?}` (combustion, signals flowing through a chip).
- Step fields: `focus`, `highlight`, `isolate`, `hide`, `explode` (0..1), `section` (`null` turns it off), `xray`, `time` (a hold time, or `[from, to]` played over the step), `loop`, `duration`, `camera`, `stat`. `explode`, `xray` and `section` carry over to later steps until changed.

## Output format

One or two spoken sentences saying what they're about to see, then the `model3d` block. Don't explain the JSON.
