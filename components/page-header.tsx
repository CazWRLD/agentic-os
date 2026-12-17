import type { ReactNode } from "react";

/**
 * Page title block: a "// KICKER" line, the title (VT323 with a blinking cursor in the terminal
 * themes, the earlier semibold title in Mission and Light), a one-line live subtitle, and
 * optional controls on the right.
 */
export function PageHeader({ kicker, title, sub, right }: { kicker: string; title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <header data-no-kicker="" className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <p className="kicker">{"// "}{kicker}</p>
        <h1 className="page-title mt-1">{title}</h1>
        {sub && <p className="mt-1.5 max-w-2xl text-sm text-[hsl(var(--fg-dim))]">{sub}</p>}
      </div>
      {right && <div className="flex shrink-0 flex-wrap items-center gap-2">{right}</div>}
    </header>
  );
}
