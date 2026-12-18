/**
 * What the assistant is told about 3D models in the Learning Station. Short enough
 * to ride along with every Learning Station message; the full reference is the
 * learn-3d-model skill (hermes/skills/caio/learn-3d-model.md).
 */

import { builtinList } from "./examples";

export function modelGuide(): string {
  const ids = builtinList().map((m) => `${m.id} (${m.title})`).join(", ");
  return (
    "\n\n3D MODELS: the Learning Station has a 3D view for how physical things and systems work. To show one, put a fenced block in your reply " +
    "with the language model3d. It opens beside the chat when your reply ends. " +
    `Built-in models: ${ids}. To open one: \`\`\`model3d\n{"open":"engine-4stroke"}\n\`\`\`. ` +
    "For anything else, write a whole model as JSON in the block: " +
    '{"format":"darkhorse.model/1","id":"kebab-id","title":"…","summary":"…","units":"1 unit = 10 mm","camera":{"position":[x,y,z],"target":[x,y,z]},' +
    '"cycle":{"seconds":4,"label":"crank","scale":720},"parts":[…],"steps":[…]}. ' +
    'A part: {"id","name","parent"?,"kind":"system|assembly|part|subpart","geometry"?,"position"?,"rotation"? (degrees),"color"? ("#hex"),"metal"?,"rough"?,"opacity"?,"finish"? (a real surface for the Studio look: steel, polished-steel, cast-iron, aluminium, brass, gilded, copper, ruby, glass, silicon, pcb, rubber, plastic, paint; otherwise read from "material", so name materials precisely),' +
    '"repeat"?:{"count","offset"},"function","material","connects":[ids],"specs":{…},"anim"?:[…],"detail"? (id of a deeper model)}. ' +
    "Children sit relative to their parent; a part with no geometry is a group. y is up. " +
    'Geometry types: box{size:[x,y,z]}, cylinder{radius,height} (along y), tube{outer,inner,height}, sphere{radius}, cone, torus{radius,tube} (in the x-y plane), ' +
    "capsule, gear{teeth,radius,thickness,spokes?} (x-y plane), bolt{radius,length,head?}, hex{radius,height,bore?}, helix{radius,pitch,turns,wire}, spiral{inner,outer,turns,wire}, glb{src}, " +
    "and the three that make it look real: lathe{profile:[[r,y],…]} (any turned or round part spun about y: pistons, nozzles, bottles, bones, domes), " +
    "extrude{shape:[[x,y],…],depth,holes?:[[[x,y],…]]} (any flat outline with holes, along z: brackets, rods, housings, boards, blades, leaves), " +
    "sweep{points:[[x,y,z],…],radius,radiusEnd?} (a smooth tube through points: hoses, cables, wires, vessels, nerves). Prefer these to boxes and cylinders whenever the real part is curved or cut out. " +
    "Motion over one cycle t=0..1: rotate{axis,turns}, tick{axis,turns,steps}, oscillate{axis,amplitude°,count}, slide{axis,amplitude,count}, " +
    "piston{axis,r,l,turns} and rod{axis,pivot,r,l,turns} (exact slider-crank), lift{axis,lift,windows:[[a,b]]}, glow{windows,color,fade}. " +
    'A step: {"title","say" (one or two spoken sentences: you narrate it),"focus":[ids],"highlight":[ids],"isolate"?,"hide"?,"explode"? 0..1,' +
    '"section"?:{"axis":"x|y|z","offset"},"xray"?,"time"?: t or [from,to],"loop"?,"stat"?:{"value","unit","label"}}. ' +
    "Go for real detail: true proportions, real outlines, fasteners, fillets and hoses where the real thing has them, every meaningful part named with its function, material and connections, 30 to 120 parts, 5 to 9 steps that teach in order. " +
    "Give parts that deserve a closer look a detail id, and when asked build that deeper model with parentModel set. " +
    "Keep the JSON valid (no comments). Big models can be saved instead as ~/.hermes/agentic-os/models/<id>.json, then opened with {\"open\":\"<id>\"}."
  );
}

/** One line for chats outside the Learning Station. */
export const MODEL_HINT =
  " To show how something physical works in 3D (an engine, a watch, a chip, an organ), reply with a ```model3d block: " +
  '{"open":"engine-4stroke"} opens a built-in (also watch-train, gpu-card), or write a whole model (format in the learn-3d-model skill). ' +
  "It opens in the Learning Station's 3D view beside the chat.";
