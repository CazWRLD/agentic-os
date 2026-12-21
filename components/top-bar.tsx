"use client";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { ChevronRight, MessageSquare, Search } from "lucide-react";
import { cn } from "@/lib/cn";
import { FoldToOrb } from "@/components/orb/orb-bridge";

const SEGMENT_LABELS: Record<string, string> = {
  skills: "Skills",
  ceo: "CEO Pack",
  cro: "Revenue Pack",
  cmo: "Marketing Pack",
  cpo: "Product Pack",
  cto: "Engineering Pack",
  caio: "AI Ops Pack",
  cfo: "Finance Pack",
  wiki: "Wiki",
  journal: "Journal",
  sources: "Sources",
  automations: "Automations",
  settings: "Settings",
  media: "Media Lab",
  map: "Business Map",
  ideas: "Idea Map",
  polish: "Polish",
};

function humanize(seg: string): string {
  if (SEGMENT_LABELS[seg] !== undefined) return SEGMENT_LABELS[seg];
  if (seg.startsWith("[")) return seg;
  if (/^p(?=.*\d)[a-z0-9]{12,}$/.test(seg)) return "Screen"; // a polish
  return decodeURIComponent(seg).replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function TopBar({ agent = "Celeste", token }: { agent?: string; token?: string }) {
  const path = usePathname();
  const segments = path.split("/").filter(Boolean);
  const trail = segments.length === 0 ? ["Brain"] : segments.map(humanize);
  // Only the top-level section is linked: deeper segments are not always pages of their own.
  const hrefs = segments.map((s, i) => (i === 0 ? "/" + s : null));
  const onChat = path.startsWith("/chat");

  return (
    <div className="hidden md:flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface)/0.7)] px-6 backdrop-blur dense">
      <nav aria-label="Breadcrumb" className="crumbs flex min-w-0 items-center gap-1.5 text-xs">
        <Link href="/" className="text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-secondary))] transition-colors">
          <span className="crumb-chev">Console</span>
          <span className="crumb-slash">dark-horse</span>
        </Link>
        {trail.map((label, i) => {
          const last = i === trail.length - 1;
          return (
            <span key={i} className="flex min-w-0 items-center gap-1.5">
              <ChevronRight className="crumb-chev h-3 w-3 shrink-0 text-[hsl(var(--fg-dim))]" />
              <span className="crumb-slash" aria-hidden>/</span>
              {last || !hrefs[i] ? (
                <span
                  aria-current={last ? "page" : undefined}
                  className={cn("truncate", last ? "text-[hsl(var(--fg-primary))] font-medium" : "text-[hsl(var(--fg-dim))]")}
                >
                  {label}
                </span>
              ) : (
                <Link href={hrefs[i]} className="truncate text-[hsl(var(--fg-dim))] hover:text-[hsl(var(--fg-secondary))] transition-colors">
                  {label}
                </Link>
              )}
            </span>
          );
        })}
      </nav>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event("aos:quickjump"))}
          className="flex h-8 w-56 items-center gap-2 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] px-2.5 text-xs text-[hsl(var(--fg-dim))] transition-colors hover:border-[hsl(var(--border-strong))] hover:text-[hsl(var(--fg-secondary))]"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 text-left">Jump to a page…</span>
          <kbd className="rounded border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))] px-1 font-mono text-[10px]">Ctrl K</kbd>
        </button>
        {!onChat && (
          <Link
            href="/chat"
            className="flex h-8 items-center gap-1.5 rounded-md bg-gradient-to-br from-[hsl(var(--accent-base))] to-[hsl(var(--accent-glow))] px-3 text-xs font-medium text-white shadow-sm transition-opacity hover:opacity-90"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Ask {agent}
          </Link>
        )}
        {token && <FoldToOrb token={token} agent={agent} />}
        <span className="ml-1 font-mono text-[10px] text-[hsl(var(--fg-dim))]">
          {new Date().toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
        </span>
      </div>
    </div>
  );
}
