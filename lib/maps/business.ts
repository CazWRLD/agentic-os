/**
 * The Business Map: the company on one canvas. A company card, a column per department,
 * and in each column a strategy, then the systems that run it (tools + short procedures).
 *
 * Pure: the page, the API and the tests all apply the same edits through applyBusiness().
 * Every edit is one of four verbs (add, update, move, delete) on a card. A card is named by
 * its id, or by its name when only one card has it.
 */

export type Procedure = { id: string; name: string; steps: string[] };
export type System = { id: string; name: string; tools: string[]; procedures: Procedure[] };
export type Department = { id: string; name: string; strategy: string[]; systems: System[] };
export type BusinessMap = {
  format: "darkhorse.business/1";
  rev: number;
  updated: number;
  company: { name: string; purpose: string };
  departments: Department[];
};

export type CardFields = { name?: string; purpose?: string; strategy?: string[] | string; tools?: string[] | string; steps?: string[] | string; procedures?: { name: string; steps?: string[] }[] };
export type BusinessOp =
  | ({ op: "add"; in: string; id?: string; index?: number } & CardFields)
  | ({ op: "update"; id: string } & CardFields)
  | { op: "move"; id: string; to?: string; index?: number }
  | { op: "delete"; id: string };

export type Found =
  | { kind: "department"; card: Department; list: Department[]; index: number }
  | { kind: "system"; card: System; list: System[]; index: number; department: Department }
  | { kind: "procedure"; card: Procedure; list: Procedure[]; index: number; department: Department; system: System };

const LIMIT = { name: 80, purpose: 400, line: 400, lines: 30, tools: 30, departments: 30, systems: 40, procedures: 40 };

export const newId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
const ID = /^[a-z]_[a-z0-9]{3,20}$/;

function name(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, LIMIT.name) : "";
  if (!s) throw new Error("Give the card a name.");
  return s;
}

/** Lines of text from an array, or from one string split on new lines (or commas, for tools). */
export function lines(raw: unknown, max = LIMIT.lines, split: RegExp = /\r?\n/): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(split) : [];
  return list.filter((x): x is string => typeof x === "string").map((x) => x.replace(/\s+/g, " ").trim().slice(0, LIMIT.line)).filter(Boolean).slice(0, max);
}

function tools(raw: unknown): string[] {
  const seen = new Set<string>();
  return lines(raw, LIMIT.tools, /[\r\n,]+/).map((t) => t.slice(0, 40)).filter((t) => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
}

export function* cards(map: BusinessMap): Generator<Found> {
  for (const [di, d] of map.departments.entries()) {
    yield { kind: "department", card: d, list: map.departments, index: di };
    for (const [si, s] of d.systems.entries()) {
      yield { kind: "system", card: s, list: d.systems, index: si, department: d };
      for (const [pi, p] of s.procedures.entries()) yield { kind: "procedure", card: p, list: s.procedures, index: pi, department: d, system: s };
    }
  }
}

export function findCard(map: BusinessMap, ref: string): Found {
  const all = [...cards(map)];
  const byId = all.find((f) => f.card.id === ref);
  if (byId) return byId;
  const same = all.filter((f) => f.card.name.toLowerCase() === String(ref).trim().toLowerCase());
  if (same.length === 1) return same[0];
  if (same.length) throw new Error(`${same.length} cards are called "${ref}". Use an id: ${same.map((f) => `${f.card.id} (${f.kind})`).join(", ")}.`);
  throw new Error(`No card on the map is called "${ref}".`);
}

function place<T>(list: T[], card: T, index: unknown) {
  const at = typeof index === "number" && Number.isFinite(index) ? Math.max(0, Math.min(list.length, Math.trunc(index))) : list.length;
  list.splice(at, 0, card);
}

function room(list: unknown[], max: number, what: string) {
  if (list.length >= max) throw new Error(`That's the most ${what} this card can hold (${max}).`);
}

function fresh(map: BusinessMap, id: unknown, prefix: string): string {
  if (typeof id !== "string") return newId(prefix);
  if (!ID.test(id) || id[0] !== prefix) throw new Error("Bad card id.");
  if ([...cards(map)].some((f) => f.card.id === id)) throw new Error("That card is already on the map.");
  return id;
}

function one(map: BusinessMap, op: BusinessOp) {
  if (!op || typeof op !== "object") throw new Error("Each edit is an object with an op.");
  if (op.op === "add") {
    if (op.in === "company") {
      room(map.departments, LIMIT.departments, "departments");
      return place(map.departments, { id: fresh(map, op.id, "d"), name: name(op.name), strategy: lines(op.strategy), systems: [] }, op.index);
    }
    const parent = findCard(map, op.in);
    if (parent.kind === "department") {
      room(parent.card.systems, LIMIT.systems, "systems");
      const procedures = (Array.isArray(op.procedures) ? op.procedures : []).slice(0, LIMIT.procedures).map((p) => ({ id: newId("p"), name: name(p?.name), steps: lines(p?.steps) }));
      return place(parent.card.systems, { id: fresh(map, op.id, "s"), name: name(op.name), tools: tools(op.tools), procedures }, op.index);
    }
    if (parent.kind === "system") {
      room(parent.card.procedures, LIMIT.procedures, "procedures");
      return place(parent.card.procedures, { id: fresh(map, op.id, "p"), name: name(op.name), steps: lines(op.steps) }, op.index);
    }
    throw new Error("A procedure can't hold other cards. Add to a department or a system.");
  }
  if (op.op === "update") {
    if (op.id === "company") {
      if (op.name !== undefined) map.company.name = name(op.name);
      if (op.purpose !== undefined) map.company.purpose = String(op.purpose).trim().slice(0, LIMIT.purpose);
      return;
    }
    const f = findCard(map, op.id);
    const takes = { department: "strategy", system: "tools", procedure: "steps" }[f.kind];
    for (const k of ["strategy", "tools", "steps", "purpose", "procedures"] as const) {
      if (op[k] !== undefined && k !== takes) throw new Error(`A ${f.kind} has no ${k}.${k === "procedures" ? " Add each one with op add." : ""}`);
    }
    if (op.name !== undefined) f.card.name = name(op.name);
    if (f.kind === "department" && op.strategy !== undefined) f.card.strategy = lines(op.strategy);
    if (f.kind === "system" && op.tools !== undefined) f.card.tools = tools(op.tools);
    if (f.kind === "procedure" && op.steps !== undefined) f.card.steps = lines(op.steps);
    return;
  }
  if (op.op === "move") {
    const f = findCard(map, op.id);
    if (f.kind === "department") {
      if (op.to && op.to !== "company") throw new Error("Departments sit side by side; they can't go inside another card.");
      f.list.splice(f.index, 1);
      return place(f.list, f.card, op.index);
    }
    const to = op.to ? findCard(map, op.to) : null;
    if (f.kind === "system") {
      const home = to ?? { kind: "department" as const, card: f.department };
      if (home.kind !== "department") throw new Error("A system moves into a department.");
      if (home.card !== f.department) room(home.card.systems, LIMIT.systems, "systems");
      f.list.splice(f.index, 1);
      return place(home.card.systems, f.card, op.index);
    }
    const home = to ?? { kind: "system" as const, card: f.system };
    if (home.kind !== "system") throw new Error("A procedure moves into a system.");
    if (home.card !== f.system) room(home.card.procedures, LIMIT.procedures, "procedures");
    f.list.splice(f.index, 1);
    return place(home.card.procedures, f.card, op.index);
  }
  if (op.op === "delete") {
    if ((op.id as string) === "company") throw new Error("The company card stays. Rename it instead.");
    const f = findCard(map, op.id);
    f.list.splice(f.index, 1);
    return;
  }
  throw new Error(`Unknown edit "${(op as { op?: string }).op}". Use add, update, move or delete.`);
}

/** Apply edits to a copy. All of them land, or none do (it throws, naming the edit that failed). */
export function applyBusiness(map: BusinessMap, ops: BusinessOp[]): BusinessMap {
  const next = structuredClone(map);
  ops.forEach((op, i) => {
    try { one(next, op); } catch (e) { throw new Error(ops.length > 1 ? `Edit ${i + 1}: ${(e as Error).message}` : (e as Error).message); }
  });
  return next;
}

/** The map as an indented outline: what the assistant reads. */
export function outline(map: BusinessMap): string {
  const out = [`${map.company.name} [company]${map.company.purpose ? `: ${map.company.purpose}` : ""}`];
  for (const d of map.departments) {
    out.push(`\n${d.name} [${d.id}]`);
    for (const s of d.strategy) out.push(`  strategy: ${s}`);
    for (const s of d.systems) {
      out.push(`  ${s.name} [${s.id}]  tools: ${s.tools.join(", ") || "none listed"}`);
      for (const p of s.procedures) {
        out.push(`    ${p.name} [${p.id}]`);
        p.steps.forEach((t, i) => out.push(`      ${i + 1}. ${t}`));
      }
    }
  }
  return out.join("\n");
}

/** A first map to edit: common departments and systems. Tools are left empty, since only you know yours. */
export function starterBusiness(): BusinessMap {
  type P = [string, ...string[]];
  const dept = (n: string, strategy: string, ...systems: [string, ...P[]][]): Department => ({
    id: newId("d"), name: n, strategy: [strategy],
    systems: systems.map(([s, ...ps]) => ({ id: newId("s"), name: s, tools: [], procedures: ps.map(([p, ...steps]) => ({ id: newId("p"), name: p, steps })) })),
  });
  return {
    format: "darkhorse.business/1", rev: 0, updated: 0,
    company: { name: "Your company", purpose: "Who you serve, and what they can do because of you." },
    departments: [
      dept("Marketing", "Own one clear message for one kind of buyer.",
        ["Content", ["Publish a piece", "Pick one question buyers keep asking", "Answer it with a real example", "Post it, then reuse it in two shorter forms"]],
        ["Audience", ["Weekly check", "Note what brought in new people", "Do more of the best one next week"]]),
      dept("Sales", "Talk to fewer, better-fit people and always know the next step.",
        ["Pipeline", ["New lead", "Reply the same day", "Ask what they need and by when", "Write down the next step and its date"]],
        ["Proposals", ["Send a proposal", "Restate the problem in their words", "Give one price and what it covers", "Follow up after three days"]]),
      dept("Product & Services", "Make the thing people already pay for clearly better.",
        ["Roadmap", ["Choose what's next", "List what customers asked for", "Pick the one that keeps the most of them", "Say no to the rest for now"]],
        ["Delivery", ["Ship a change", "Test it as a customer would", "Release it", "Tell the people who asked for it"]]),
      dept("Operations", "Anything done twice gets written down here.",
        ["Weekly rhythm", ["Monday start", "Review last week's promises", "Choose three outcomes for this week"]],
        ["Suppliers", ["Add a supplier", "Compare two options", "Record cost, contact and renewal date"]]),
      dept("Finance", "Know the runway at any moment.",
        ["Money in", ["Invoice a customer", "Send it the day work is done", "Check it is paid by the due date"]],
        ["Money out", ["Month end", "Match every charge to a receipt", "Cancel what nobody used", "Update the runway number"]]),
      dept("HR", "Keep a small team of people who want to be here.",
        ["Hiring", ["Fill a role", "Write what the person will own", "Try a small paid task together", "Decide within a week"]],
        ["First month", ["Welcome someone", "Give access and one contact", "Agree on a first result", "Talk at the end of each week"]]),
      dept("IT", "Few tools, all backed up, all with an owner.",
        ["Accounts and access", ["Someone leaves", "Remove their access that day", "Hand their files to a new owner"]],
        ["Backups", ["Monthly test", "Restore one file from the backup", "Write down the date it worked"]]),
      dept("Legal & Compliance", "No surprises: every promise and deadline is on record.",
        ["Agreements", ["Sign a contract", "Read the end date and exit terms", "Have a lawyer check anything unusual", "File the signed copy"]],
        ["Deadlines", ["Quarterly look", "List filings and renewals coming up", "Put each on the calendar with an owner"]]),
    ],
  };
}

/** Whatever was on disk, made safe to draw. */
export function readBusiness(raw: unknown): BusinessMap | null {
  const r = raw as Partial<BusinessMap> | null;
  if (!r || typeof r !== "object" || !Array.isArray(r.departments)) return null;
  const id = (v: unknown, p: string) => (typeof v === "string" && ID.test(v) ? v : newId(p));
  const nm = (v: unknown) => (typeof v === "string" && v.trim() ? v.slice(0, LIMIT.name) : "Untitled");
  return {
    format: "darkhorse.business/1", rev: Number(r.rev) || 0, updated: Number(r.updated) || 0,
    company: { name: nm(r.company?.name), purpose: typeof r.company?.purpose === "string" ? r.company.purpose : "" },
    departments: r.departments.filter(Boolean).map((d) => ({
      id: id(d.id, "d"), name: nm(d.name), strategy: lines(d.strategy),
      systems: (Array.isArray(d.systems) ? d.systems : []).filter(Boolean).map((s) => ({
        id: id(s.id, "s"), name: nm(s.name), tools: tools(s.tools),
        procedures: (Array.isArray(s.procedures) ? s.procedures : []).filter(Boolean).map((p) => ({ id: id(p.id, "p"), name: nm(p.name), steps: lines(p.steps) })),
      })),
    })),
  };
}
