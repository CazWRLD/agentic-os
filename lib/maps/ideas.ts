/**
 * The Idea Map: references sorted by what they do, not by how they look.
 * Four levels: purpose (what it's for) > area (what it works on) > technique (the move) > item
 * (an image, link or note that shows it). A card can sit under several parents; the first one
 * is its home. An item with no parent is unsorted.
 *
 * Pure: the page, the API and the tests share applyIdeas() and layoutIdeas().
 */

export const LEVELS = ["purpose", "area", "technique", "item"] as const;
export type Level = (typeof LEVELS)[number];
export type ItemKind = "image" | "link" | "note";
export type Idea = { id: string; level: Level; name: string; note: string; in: string[]; kind?: ItemKind; url?: string; image?: string };
export type IdeaMap = { format: "darkhorse.ideas/1"; rev: number; updated: number; nodes: Idea[] };

type Fields = { name?: string; note?: string; in?: string[] | string; url?: string; image?: string };
export type IdeaOp =
  | ({ op: "add"; id?: string; level?: Level; kind?: ItemKind } & Fields)
  | ({ op: "update"; id: string } & Omit<Fields, "image">)
  | { op: "delete"; id: string };

const MAX_NODES = 3000;
const ID = /^i_[a-z0-9]{3,20}$/;
export const IMAGE_NAME = /^[a-z0-9]{8,40}\.(png|jpg|webp|gif)$/;
export const newIdeaId = () => `i_${Math.random().toString(36).slice(2, 11)}`;

const oneLine = (raw: unknown, max: number) => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, max) : "");
const text = (raw: unknown) => (typeof raw === "string" ? raw.trim().slice(0, 2000) : "");
const a = (level: Level) => (level === "area" || level === "item" ? "an" : "a");

/** Only web addresses: anything else (javascript:, file:) is refused. */
export function webUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try { const u = new URL(raw.trim()); return /^https?:$/.test(u.protocol) && u.href.length <= 2000 ? u.href : null; } catch { return null; }
}

export function findIdea(map: IdeaMap, ref: string): Idea {
  const byId = map.nodes.find((n) => n.id === ref);
  if (byId) return byId;
  const same = map.nodes.filter((n) => n.name.toLowerCase() === String(ref).trim().toLowerCase());
  if (same.length === 1) return same[0];
  if (same.length) throw new Error(`${same.length} cards are called "${ref}". Use an id: ${same.map((n) => `${n.id} (${n.level})`).join(", ")}.`);
  throw new Error(`No card on the map is called "${ref}".`);
}

function parents(map: IdeaMap, raw: Fields["in"]): Idea[] {
  const refs = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return [...new Set(refs.map((r) => findIdea(map, r)))];
}

function checkParents(level: Level, up: Idea[]) {
  const want = LEVELS[LEVELS.indexOf(level) - 1];
  if (!want && up.length) throw new Error("A purpose is the top level; it can't sit under another card.");
  for (const p of up) if (p.level !== want) throw new Error(`${a(level) === "an" ? "An" : "A"} ${level} sits under ${a(want)} ${want}, and "${p.name}" is ${a(p.level)} ${p.level}.`);
  if (want && level !== "item" && !up.length) throw new Error(`Say which ${want} this ${level} sits under.`);
}

function one(map: IdeaMap, op: IdeaOp) {
  if (!op || typeof op !== "object") throw new Error("Each edit is an object with an op.");
  if (op.op === "add") {
    if (map.nodes.length >= MAX_NODES) throw new Error(`The map holds up to ${MAX_NODES} cards.`);
    const up = parents(map, op.in);
    const level = op.level ?? (up.length ? LEVELS[LEVELS.indexOf(up[0].level) + 1] : "item");
    if (!LEVELS.includes(level)) throw new Error("Nothing can sit under an item.");
    checkParents(level, up);
    const id = op.id ?? newIdeaId();
    if (!ID.test(id)) throw new Error("Bad card id.");
    if (map.nodes.some((n) => n.id === id)) throw new Error("That card is already on the map.");
    const node: Idea = { id, level, name: oneLine(op.name, 100), note: text(op.note), in: up.map((p) => p.id) };
    if (level === "item") {
      node.kind = op.kind ?? (op.image ? "image" : op.url ? "link" : "note");
      if (op.url) {
        const u = webUrl(op.url);
        if (!u) throw new Error("A link has to be a web address (https://…).");
        node.url = u;
      }
      if (node.kind === "image") {
        if (!op.image || !IMAGE_NAME.test(op.image)) throw new Error("Add images on the page, by dropping the file.");
        node.image = op.image;
      }
      if (node.kind === "link" && !node.url) throw new Error("A link needs its web address.");
      if (!node.name && node.url) node.name = new URL(node.url).hostname.replace(/^www\./, "");
    }
    if (!node.name) throw new Error("Give the card a name.");
    map.nodes.push(node);
    return;
  }
  if (op.op === "update") {
    const n = findIdea(map, op.id);
    if (op.name !== undefined) {
      const name = oneLine(op.name, 100);
      if (!name) throw new Error("Give the card a name.");
      n.name = name;
    }
    if (op.note !== undefined) n.note = text(op.note);
    if (op.url !== undefined) {
      if (n.level !== "item") throw new Error("Only items have a link.");
      const u = webUrl(op.url);
      if (!u && (op.url.trim() || n.kind === "link")) throw new Error("A link has to be a web address (https://…).");
      if (u) n.url = u; else delete n.url;
    }
    if (op.in !== undefined) { const up = parents(map, op.in); checkParents(n.level, up); n.in = up.map((p) => p.id); }
    return;
  }
  if (op.op === "delete") {
    // Branches left with no parent go too; items stay, unsorted, so no reference is lost by accident.
    const gone = [findIdea(map, op.id).id];
    for (let i = 0; i < gone.length; i++) {
      for (const n of map.nodes) {
        if (!n.in.includes(gone[i])) continue;
        n.in = n.in.filter((p) => p !== gone[i]);
        if (!n.in.length && n.level !== "item") gone.push(n.id);
      }
    }
    const out = new Set(gone);
    map.nodes = map.nodes.filter((n) => !out.has(n.id));
    return;
  }
  throw new Error(`Unknown edit "${(op as { op?: string }).op}". Use add, update or delete.`);
}

export function applyIdeas(map: IdeaMap, ops: IdeaOp[]): IdeaMap {
  const next = structuredClone(map);
  ops.forEach((op, i) => {
    try { one(next, op); } catch (e) { throw new Error(ops.length > 1 ? `Edit ${i + 1}: ${(e as Error).message}` : (e as Error).message); }
  });
  return next;
}

/** A card's way up and down: everything above it, everything below it. */
export function pathOf(map: IdeaMap, id: string): { up: Set<string>; down: Set<string> } {
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const up = new Set([id]), down = new Set([id]);
  for (const x of up) for (const p of byId.get(x)?.in ?? []) up.add(p);
  for (const x of down) for (const n of map.nodes) if (n.in.includes(x)) down.add(n.id);
  return { up, down };
}

/** The home path, top first: purpose, area, technique, item. */
export function homePath(map: IdeaMap, id: string): Idea[] {
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const out: Idea[] = [];
  for (let n = byId.get(id); n && out.length < 4; n = byId.get(n.in[0])) out.unshift(n);
  return out;
}

/** The map as an outline for the assistant. `imageDir` turns image names into paths it can open. */
export function ideasOutline(map: IdeaMap, imageDir = ""): string {
  const out: string[] = [];
  const item = (n: Idea, pad: string) => {
    const where = n.kind === "image" ? ` image: ${imageDir ? `${imageDir}/` : ""}${n.image}` : "";
    out.push(`${pad}- ${n.name} [${n.id}] (${n.kind})${where}${n.url ? ` ${n.url}` : ""}${n.note ? ` | ${n.note.replace(/\s+/g, " ").slice(0, 200)}` : ""}`);
  };
  const walk = (n: Idea, depth: number) => {
    const pad = "  ".repeat(depth);
    if (n.level === "item") return item(n, pad);
    out.push(`${pad}${n.name} [${n.id}] (${n.level})${n.note ? `: ${n.note.replace(/\s+/g, " ")}` : ""}`);
    for (const k of map.nodes) if (k.in.includes(n.id)) walk(k, depth + 1);
  };
  for (const p of map.nodes) if (p.level === "purpose") walk(p, 0);
  const loose = map.nodes.filter((n) => n.level === "item" && !n.in.length);
  out.push("", loose.length ? "UNSORTED" : "Nothing is unsorted.");
  for (const n of loose) item(n, "  ");
  return out.join("\n");
}

export function readIdeas(raw: unknown): IdeaMap | null {
  const r = raw as Partial<IdeaMap> | null;
  if (!r || typeof r !== "object" || !Array.isArray(r.nodes)) return null;
  const nodes = r.nodes.filter((n) => n && ID.test(n.id) && LEVELS.includes(n.level)).map((n): Idea => {
    const node: Idea = { id: n.id, level: n.level, name: oneLine(n.name, 100) || "Untitled", note: text(n.note), in: Array.isArray(n.in) ? n.in : [] };
    if (n.level !== "item") return node;
    const url = webUrl(n.url);
    if (url) node.url = url;
    if (IMAGE_NAME.test(n.image ?? "")) node.image = n.image;
    node.kind = node.image ? "image" : n.kind === "link" && url ? "link" : "note";
    return node;
  });
  const level = new Map(nodes.map((n) => [n.id, n.level]));
  for (const n of nodes) n.in = n.in.filter((p) => level.get(p) === LEVELS[LEVELS.indexOf(n.level) - 1]);
  return { format: "darkhorse.ideas/1", rev: Number(r.rev) || 0, updated: Number(r.updated) || 0, nodes };
}

/** A first set of purposes, areas and techniques to sort references into. All of it can be changed. */
export function starterIdeas(): IdeaMap {
  const nodes: Idea[] = [];
  const add = (level: Level, name: string, note: string, up?: string) => { const id = newIdeaId(); nodes.push({ id, level, name, note, in: up ? [up] : [] }); return id; };
  const seed: [string, string, [string, string, [string, string][]][]][] = [
    ["Stop the scroll", "Win the first second of attention.", [
      ["Colour", "What the eye lands on first.", [["One loud colour", "A single bright colour in a quiet frame."], ["Clashing pair", "Two colours that fight on purpose."]]],
      ["Scale", "Size used as a surprise.", [["Giant detail", "Something small shown huge."], ["Tiny subject", "A small figure in a lot of empty space."]]],
      ["Oddity", "Something that shouldn't be there.", [["Wrong place", "A normal thing somewhere it doesn't belong."], ["Swapped part", "One piece replaced by something else."]]],
    ]],
    ["Make it clear", "Understood without explaining.", [
      ["Layout", "Where things sit.", [["One thing per frame", "Everything but the point is removed."], ["Side by side", "Before and after, or this and that."]]],
      ["Type", "How words are set.", [["Words as picture", "The text itself is the image."], ["Big then small", "One line leads and the rest supports."]]],
    ]],
    ["Earn trust", "Feels real and well made.", [
      ["Proof", "Showing instead of claiming.", [["Hands at work", "The making is visible."], ["Real use", "Shown where it's actually used."]]],
      ["Craft", "Care you can see.", [["Honest texture", "Grain, paper, metal, skin."], ["Steady system", "The same few rules every time."]]],
    ]],
    ["Make them feel", "Remembered for the mood.", [
      ["Story", "Something is happening.", [["Moment before", "Frozen just before it happens."], ["Missing piece", "The viewer finishes the picture."]]],
      ["Light", "Mood before meaning.", [["Low warm light", "Close, calm, late in the day."], ["Hard shadow", "Tension and drama."]]],
    ]],
  ];
  for (const [p, pn, areas] of seed) {
    const pid = add("purpose", p, pn);
    for (const [area, an, techs] of areas) {
      const aid = add("area", area, an, pid);
      for (const [t, tn] of techs) add("technique", t, tn, aid);
    }
  }
  return { format: "darkhorse.ideas/1", rev: 0, updated: 0, nodes };
}
