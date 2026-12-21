/** A polish: one screen, taken from rough to finished in steps. Step 0 is the screen as it was. */
export type Change = { what: string; from?: string; to?: string; why?: string; /** CSS selector of the part it touches. */ at?: string };
export type Step = { name: string; changes: Change[]; html: string };
export type StepMeta = Omit<Step, "html">;
export type Polish = {
  format: "darkhorse.polish/1";
  id: string; title: string; created: number; updated: number; rev: number;
  width: number; height: number;
  source: { image?: string; url?: string; note?: string };
  steps: StepMeta[];
  sample?: boolean;
};
export const POLISH_ID = /^p[a-z0-9]{8,24}$/;
export const MAX_HTML = 2 << 20;
export const MAX_STEPS = 13;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

export function cleanChanges(raw: unknown): Change[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 24).flatMap((r) => {
    const c = (typeof r === "string" ? { what: r } : r ?? {}) as Record<string, unknown>;
    const what = text(c.what, 160);
    if (!what) return [];
    const out: Change = { what };
    for (const k of ["from", "to"] as const) { const v = text(typeof c[k] === "number" ? String(c[k]) : c[k], 60); if (v) out[k] = v; }
    const why = text(c.why, 240); if (why) out.why = why;
    const at = text(c.at, 160); if (at) out.at = at;
    return [out];
  });
}

export function cleanStep(raw: unknown): Step {
  const r = (raw ?? {}) as Record<string, unknown>;
  const html = typeof r.html === "string" ? r.html : "";
  if (!/<[a-z!]/i.test(html)) throw new Error("A step needs the whole screen as HTML.");
  if (html.length > MAX_HTML) throw new Error("That page is over 2 MB. Leave out what the screen doesn't show.");
  const name = text(r.name, 60);
  if (!name) throw new Error("A step needs a short name, like \"Spacing\".");
  return { name, changes: cleanChanges(r.changes), html };
}

export const size = (v: unknown, min: number, max: number, d: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : d;
};

export function readPolish(raw: unknown): Polish | null {
  const p = raw as Polish | null;
  if (!p || p.format !== "darkhorse.polish/1" || !POLISH_ID.test(p.id) || !Array.isArray(p.steps)) return null;
  return p;
}

/**
 * The page a step is shown in. It may not run scripts or load anything from the internet:
 * the policy comes first so it holds for everything after it, and the frame has no script permission either.
 */
export function framed(html: string): string {
  const safe = html.replace(/<meta[^>]+http-equiv[^>]*>/gi, "").replace(/<base\b[^>]*>/gi, "");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">${safe}`;
}
