import { NextRequest } from "next/server";
import { finishOpenRouter, NONCE } from "@/lib/backups";

export const dynamic = "force-dynamic";

/**
 * GET /api/backups/openrouter/<nonce>?code=...   OpenRouter's OAuth redirect lands here.
 *
 * No Console token: the browser that signed in doesn't have it. The single-use nonce in the path
 * (made by POST /api/backups openrouter-start, valid 10 minutes) is what makes the request ours, and
 * PKCE means a stolen code is useless without the verifier, which never leaves this server.
 * The key goes straight into the profile's .env; the page only says whether it worked.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ nonce: string }> }) {
  const { nonce } = await ctx.params;
  if (!NONCE.test(nonce)) return page(false, "This isn't a Dark Horse sign-in link.");
  const q = req.nextUrl.searchParams;
  const err = q.get("error");
  if (err) return page(false, `OpenRouter didn't finish the sign-in (${err.replace(/[^\w .-]/g, "").slice(0, 80)}). Go back to Dark Horse and try again.`);
  const code = q.get("code") ?? "";
  const r = await finishOpenRouter(nonce, code);
  return page(r.ok, r.ok ? "OpenRouter is connected. The key went straight into Celeste's settings; you never have to copy it." : r.message);
}

function page(ok: boolean, message: string): Response {
  const esc = message.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Dark Horse · OpenRouter</title>
<meta name="referrer" content="no-referrer">
<style>body{background:#0b0d0c;color:#d7e3da;font:15px/1.5 ui-monospace,Consolas,monospace;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:30rem;padding:2rem;border:1px solid #233;border-radius:12px}h1{font-size:18px;margin:0 0 .5rem;color:${ok ? "#6ee7a8" : "#f87171"}}p{margin:.25rem 0;color:#9fb1a5}</style></head>
<body><main><h1>${ok ? "Connected" : "Not connected"}</h1><p>${esc}</p><p>You can close this tab and go back to Dark Horse.</p></main></body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}
