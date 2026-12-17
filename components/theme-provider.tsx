"use client";
import * as React from "react";
import { ThemeProvider as NextThemeProvider, useTheme } from "next-themes";
import { DEFAULT_THEME, LEGACY_THEME_KEY, THEME_IDS, THEME_KEY } from "@/lib/themes";

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemeProvider
      attribute="class"
      themes={THEME_IDS}
      defaultTheme={DEFAULT_THEME}
      enableSystem={false}
      disableTransitionOnChange
      storageKey={THEME_KEY}
    >
      <KeepLight />
      {children}
    </NextThemeProvider>
  );
}

/** Someone who had picked Light before themes existed keeps Light; everyone else gets the new default. */
function KeepLight() {
  const { setTheme } = useTheme();
  React.useEffect(() => {
    try {
      if (!localStorage.getItem(THEME_KEY) && localStorage.getItem(LEGACY_THEME_KEY) === "light") setTheme("light");
    } catch { /* storage blocked: stay on the default */ }
  }, [setTheme]);
  return null;
}
