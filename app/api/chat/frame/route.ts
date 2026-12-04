import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/chat/frame?url=…  →  { embeddable, reason? }
 *
 * Tells the browser panel whether a page will load inside a frame. Most big
 * sites send X-Frame-Options or a CSP frame-ancestors rule that blocks it, and
 * a blocked frame just shows blank, so the panel asks first and offers
 * "open in a new window" instead.
 */
export async function GET(req: NextRequest) {
  if (!validateToken(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const raw = req.nextUrl.searchParams.get("url") ?? "";
  let url: URL;
  try { url = new URL(raw); } catch { return NextResponse.json({ embeddable: false, reason: "not a URL" }); }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return NextResponse.json({ embeddable: false, reason: "only http and https pages open here" });
  }
  try {
    const res = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(6000) });
    res.body?.cancel().catch(() => {});
    const xfo = (res.headers.get("x-frame-options") ?? "").toLowerCase();
    if (xfo.includes("deny") || xfo.includes("sameorigin")) {
      return NextResponse.json({ embeddable: false, reason: "this site doesn't allow being shown inside another page" });
    }
    const csp = res.headers.get("content-security-policy") ?? "";
    const fa = /frame-ancestors([^;]*)/i.exec(csp)?.[1]?.trim();
    if (fa !== undefined && !/(^|\s)\*(\s|$)/.test(fa)) {
      return NextResponse.json({ embeddable: false, reason: "this site doesn't allow being shown inside another page" });
    }
    return NextResponse.json({ embeddable: true });
  } catch {
    // Can't reach it from the server (offline, VPN-only, slow): let the frame try.
    return NextResponse.json({ embeddable: true, reason: "unchecked" });
  }
}
