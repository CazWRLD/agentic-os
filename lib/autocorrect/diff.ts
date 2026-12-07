/**
 * Word-level diff between what was said (or typed) and a cleaned-up version,
 * for the "what changed" card: unchanged runs, and changed runs you can flip
 * back one at a time. Pure, no DOM.
 */

export type DiffChunk =
  | { kind: "same"; text: string }
  | { kind: "change"; from: string; to: string };

/** Words with the whitespace after each, so joining the pieces gives the text back. */
function tokens(s: string): string[] {
  return s.match(/\S+\s*|\s+/g) ?? [];
}

const norm = (w: string) => w.trim();

/** Diff two texts word by word (LCS). Joining `from`/`same` gives `a`; joining `to`/`same` gives `b`. */
export function diffWords(a: string, b: string): DiffChunk[] {
  const x = tokens(a);
  const y = tokens(b);
  // Long texts: fall back to one change rather than an O(n*m) table that's too big.
  if (x.length * y.length > 250_000) return a === b ? [{ kind: "same", text: a }] : [{ kind: "change", from: a, to: b }];
  const n = x.length;
  const m = y.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i][j] = norm(x[i]) === norm(y[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const out: DiffChunk[] = [];
  let from = "";
  let to = "";
  const flush = () => {
    if (from || to) out.push({ kind: "change", from, to });
    from = "";
    to = "";
  };
  const same = (s: string) => {
    flush();
    const last = out[out.length - 1];
    if (last?.kind === "same") last.text += s;
    else out.push({ kind: "same", text: s });
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && norm(x[i]) === norm(y[j])) {
      // Same word; keep b's spacing so the joined result is exactly b, unless it's a's.
      if (x[i] === y[j]) same(x[i]);
      else { from += x[i]; to += y[j]; }
      i++; j++;
    } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) {
      to += y[j++];
    } else {
      from += x[i++];
    }
  }
  flush();
  // A run of swapped words ("lets word" -> "Let's work") splits into one change per word,
  // so each can be put back on its own.
  return out.flatMap((c) => {
    if (c.kind !== "change") return [c];
    const f = tokens(c.from);
    const t = tokens(c.to);
    if (f.length < 2 || f.length !== t.length) return [c];
    return f.map((w, k): DiffChunk => (w === t[k] ? { kind: "same", text: w } : { kind: "change", from: w, to: t[k] }));
  }).reduce<DiffChunk[]>((acc, c) => {
    const last = acc[acc.length - 1];
    if (c.kind === "same" && last?.kind === "same") last.text += c.text;
    else acc.push(c.kind === "same" ? { ...c } : c);
    return acc;
  }, []);
}

/** Rebuild the text, taking the new side of each change unless it's listed in `reverted`. */
export function joinDiff(chunks: DiffChunk[], reverted: Set<number> = new Set()): string {
  return chunks.map((c, i) => (c.kind === "same" ? c.text : reverted.has(i) ? c.from : c.to)).join("");
}

/** Share of the original's words that a change touched (0..1). */
export function changedShare(chunks: DiffChunk[]): number {
  let total = 0;
  let changed = 0;
  for (const c of chunks) {
    const w = (s: string) => (s.match(/\S+/g) ?? []).length;
    if (c.kind === "same") total += w(c.text);
    else { total += w(c.from); changed += Math.max(w(c.from), w(c.to)); }
  }
  return total ? Math.min(1, changed / total) : 1;
}
