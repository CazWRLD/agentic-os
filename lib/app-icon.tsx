import { ImageResponse } from "next/og";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOGO_PATH } from "@/lib/brand";

let logo: string | null = null;
function logoData(): string {
  logo ??= `data:image/png;base64,${readFileSync(join(process.cwd(), "public", LOGO_PATH)).toString("base64")}`;
  return logo;
}

/**
 * The Dark Horses app icon, drawn at request time from the logo (public/brand/dark-horses.png):
 * a rounded tile with a hairline edge. `maskable` fills the whole square so launchers can crop it.
 */
export function appIcon(size: number, maskable = false): ImageResponse {
  const pad = maskable ? 0 : Math.round(size * 0.05);
  const tile = size - pad * 2;
  const radius = maskable ? 0 : Math.round(tile * 0.22);
  return new ImageResponse(
    (
      <div style={{ width: size, height: size, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent" }}>
        <div style={{ width: tile, height: tile, display: "flex", borderRadius: radius, overflow: "hidden",
          border: maskable || size < 48 ? "none" : `${Math.max(1, Math.round(size / 128))}px solid rgba(11,18,32,0.35)` }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logoData()} width={tile} height={tile} alt="" style={{ width: tile, height: tile }} />
        </div>
      </div>
    ),
    { width: size, height: size },
  );
}
