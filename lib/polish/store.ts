/**
 * Polishes on disk: ~/.hermes/agentic-os/polish/<id>/ holds polish.json, the screen after each
 * step (0.html is how it started) and the screenshot it came from. A deleted one moves to
 * polish/deleted/ so it can be put back. Override the folder with AGENTIC_OS_POLISH_DIR.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { imageKind, MAX_IMAGE } from "@/lib/maps/images";
import { sampleSteps, SAMPLE_TITLE } from "./sample";
import { cleanStep, MAX_STEPS, POLISH_ID, readPolish, size, type Polish, type Step } from "./types";

export const polishDir = () => process.env.AGENTIC_OS_POLISH_DIR ?? join(homedir(), ".hermes", "agentic-os", "polish");
const dirOf = (id: string) => { if (!POLISH_ID.test(id)) throw new Error("There's no such polish."); return join(polishDir(), id); };

function put(path: string, data: string | Buffer) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}
function save(p: Polish): Polish {
  p.rev++; p.updated = Date.now();
  put(join(dirOf(p.id), "polish.json"), JSON.stringify(p, null, 1));
  return p;
}

export function getPolish(id: string): Polish {
  let p: Polish | null = null;
  try { p = readPolish(JSON.parse(readFileSync(join(dirOf(id), "polish.json"), "utf8"))); } catch { /* below */ }
  if (!p) throw new Error("There's no such polish.");
  return p;
}
export const stepHtml = (id: string, n: number) => readFileSync(join(dirOf(id), `${n}.html`), "utf8");
export const withHtml = (p: Polish): Step[] => p.steps.map((s, n) => ({ ...s, html: stepHtml(p.id, n) }));
export function shot(p: Polish): { bytes: Buffer; ext: string } | null {
  if (!p.source.image) return null;
  try { return { bytes: readFileSync(join(dirOf(p.id), p.source.image)), ext: p.source.image.split(".").pop()! }; } catch { return null; }
}

export function listPolishes(): Polish[] {
  const root = polishDir();
  if (!existsSync(root)) { // the first visit gets one finished example to play with
    const p = create({ title: SAMPLE_TITLE, width: 1200, height: 780, html: sampleSteps()[0].html });
    for (const s of sampleSteps().slice(1)) addStep(p.id, s);
    save({ ...getPolish(p.id), sample: true });
  }
  return readdirSync(root).filter((n) => POLISH_ID.test(n)).flatMap((n) => { try { return [getPolish(n)]; } catch { return []; } }).sort((a, b) => b.updated - a.updated);
}

export function create(o: { title?: unknown; html?: unknown; url?: unknown; note?: unknown; width?: unknown; height?: unknown; image?: Buffer }): Polish {
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const url = str(o.url, 2000);
  if (url && !/^https?:\/\//i.test(url)) throw new Error("That link isn't a web address.");
  const first = o.html ? cleanStep({ name: "Before", html: o.html }) : null;
  const ext = o.image ? imageKind(o.image) : null;
  if (o.image && o.image.length > MAX_IMAGE) throw new Error("That image is over 15 MB.");
  if (o.image && !ext) throw new Error("That isn't a PNG, JPG, WebP or GIF image.");
  if (!first && !ext && !url) throw new Error("Give a screenshot, some HTML or a link to start from.");
  const id = `p${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
  mkdirSync(dirOf(id), { recursive: true });
  if (o.image) put(join(dirOf(id), `screenshot.${ext}`), o.image);
  if (first) put(join(dirOf(id), "0.html"), first.html);
  return save({
    format: "darkhorse.polish/1", id, rev: 0, created: Date.now(), updated: 0,
    title: str(o.title, 80) || (url ? new URL(url).hostname.replace(/^www\./, "") : "Untitled screen"),
    width: size(o.width, 320, 2560, 1280), height: size(o.height, 320, 2560, 800),
    source: { ...(ext ? { image: `screenshot.${ext}` } : {}), ...(url ? { url } : {}), ...(str(o.note, 1000) ? { note: str(o.note, 1000) } : {}) },
    steps: first ? [{ name: first.name, changes: [] }] : [],
  });
}

/** Add the next step, or replace step `at` (0 is the "Before" screen). */
export function addStep(id: string, raw: unknown, at?: number): Polish {
  const p = getPolish(id);
  const n = at ?? p.steps.length;
  if (!Number.isInteger(n) || n < 0 || n > p.steps.length) throw new Error(`Step ${n} doesn't come next. There ${p.steps.length === 1 ? "is 1 screen" : `are ${p.steps.length} screens`} so far.`);
  if (n >= MAX_STEPS) throw new Error(`A polish holds up to ${MAX_STEPS - 1} steps. Join some of them.`);
  const { html, ...meta } = cleanStep(raw);
  put(join(dirOf(id), `${n}.html`), html);
  p.steps[n] = n === 0 ? { name: "Before", changes: [] } : meta;
  return save(p);
}

export function update(id: string, o: { title?: unknown; width?: unknown; height?: unknown }): Polish {
  const p = getPolish(id);
  if (typeof o.title === "string" && o.title.trim()) p.title = o.title.trim().slice(0, 80);
  p.width = size(o.width, 320, 2560, p.width); p.height = size(o.height, 320, 2560, p.height);
  return save(p);
}

export function remove(id: string) {
  getPolish(id);
  const bin = join(polishDir(), "deleted");
  mkdirSync(bin, { recursive: true });
  renameSync(dirOf(id), join(bin, id));
}

/** The polish as text for the assistant, with the path of every file it may need to read. */
export function outlinePolish(p: Polish): string {
  const at = (f: string) => join(dirOf(p.id), f).replace(/\\/g, "/");
  return [
    `${p.title}  (${p.id})`, `Screen: ${p.width} x ${p.height}`,
    p.source.image ? `Screenshot: ${at(p.source.image)}` : "", p.source.url ? `Link: ${p.source.url}` : "", p.source.note ? `The user's note: ${p.source.note}` : "",
    p.steps.length ? "" : 'No screens yet. Save the screen exactly as it is now as step 0, named "Before".',
    ...p.steps.flatMap((s, n) => [`${n}. ${s.name}  ${at(`${n}.html`)}`, ...s.changes.map((c) => `   - ${c.what}${c.from || c.to ? ` (${c.from ?? "none"} -> ${c.to ?? "none"})` : ""}`)]),
  ].filter(Boolean).join("\n");
}
