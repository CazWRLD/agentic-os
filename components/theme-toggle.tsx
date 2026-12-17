"use client";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Palette } from "lucide-react";
import { cn } from "@/lib/cn";
import { THEMES, nextTheme, themeLabel } from "@/lib/themes";

/** One button that steps through the looks (Glass, Phosphor, Amber, Mission, Light). Settings has the full picker. */
export function ThemeToggle({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const now = mounted ? themeLabel(theme) : "";
  const next = mounted ? themeLabel(nextTheme(theme)) : "";

  return (
    <button
      type="button"
      onClick={() => setTheme(nextTheme(theme))}
      aria-label={mounted ? `Look: ${now}. Switch to ${next}` : "Switch look"}
      title={mounted ? `Look: ${now} (click for ${next})` : "Switch look"}
      className={cn(
        "dense inline-flex h-7 items-center justify-center gap-1.5 rounded text-[10px] font-medium",
        compact ? "w-7" : "px-2",
        "border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-surface))]",
        "text-[hsl(var(--fg-secondary))] transition-colors hover:text-[hsl(var(--fg-primary))]",
        className,
      )}
    >
      <Palette className="h-3 w-3" />
      {!compact && <span>{now}</span>}
    </button>
  );
}

/** Settings card: every look side by side, as a radio group (arrow keys move, Space picks). */
export function ThemePicker() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const current = mounted ? (theme === "dark" ? "mission" : theme) : undefined;

  return (
    <div role="radiogroup" aria-label="Look" className="grid grid-cols-2 gap-2">
      {THEMES.map((t) => {
        const on = current === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => setTheme(t.id)}
            className={cn(
              "dense flex items-center gap-2.5 rounded-md border px-2.5 py-2 text-left transition-colors",
              on
                ? "border-[hsl(var(--accent-base))] bg-[hsl(var(--accent-base)/0.08)]"
                : "border-[hsl(var(--border-default))] hover:border-[hsl(var(--border-strong))]",
            )}
          >
            <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded border border-[hsl(var(--border-strong))]" style={{ background: t.swatch[0] }}>
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.swatch[1], boxShadow: `0 0 8px ${t.swatch[1]}` }} />
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-[hsl(var(--fg-primary))]">{t.label}</span>
              <span className="block truncate text-[11px] text-[hsl(var(--fg-dim))]">{t.note}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
