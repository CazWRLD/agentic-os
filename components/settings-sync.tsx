"use client";
import { useEffect } from "react";
import { start } from "@/lib/ui-settings-client";

/** Keeps the Console's settings on disk so they don't switch back (lib/ui-settings.ts). Renders nothing. */
export function SettingsSync({ token }: { token: string }) {
  useEffect(() => start(token), [token]);
  return null;
}
