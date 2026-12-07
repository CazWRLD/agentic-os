import { appIcon } from "@/lib/app-icon";

/**
 * iPhone / iPad home-screen icon (<link rel="apple-touch-icon">).
 * iOS ignores the web manifest icons and rounds the corners itself,
 * so this is the full-bleed (maskable) tile at Apple's 180px size.
 */
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return appIcon(180, true);
}
