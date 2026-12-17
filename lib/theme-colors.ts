"use client";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";

/** Resolved colours of a few theme tokens, for SVG/canvas that can't read CSS variables. */
export function useThemeColors<K extends string>(tokens: readonly K[]): Record<K, string> {
  const { theme } = useTheme();
  const [colors, setColors] = useState<Record<K, string>>(() => Object.fromEntries(tokens.map((t) => [t, "currentColor"])) as Record<K, string>);
  const key = tokens.join();
  useEffect(() => {
    // next-themes swaps the <html> class in an effect; read once it has landed.
    const id = requestAnimationFrame(() => {
      const css = getComputedStyle(document.documentElement);
      setColors(Object.fromEntries(key.split(",").map((t) => {
        const v = css.getPropertyValue(`--${t}`).trim();
        return [t, v ? `hsl(${v})` : "currentColor"];
      })) as Record<K, string>);
    });
    return () => cancelAnimationFrame(id);
  }, [theme, key]);
  return colors;
}
