/**
 * Readable text of a web page, for the Learning Station.
 *
 * Fetches the page on the server and turns its main content into light
 * markdown (headings, paragraphs, lists, links). The Chat page shows it in
 * the browser panel's Reader view, and the assistant gets it as context, so
 * it sees the page you're reading even when the site blocks being framed.
 */

export type PageText = {
  url: string;
  title: string;
  description?: string;
  /** Markdown: ## headings, - list items, [links](https://…), blank-line paragraphs. */
  text: string;
  words: number;
  /** The page was longer than we keep. */
  cut?: boolean;
};

const MAX_BYTES = 3 << 20;
const MAX_TEXT = 80_000;
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; page: PageText }>();

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•",
  laquo: "«", raquo: "»", times: "×", deg: "°", eacute: "é", egrave: "è", aacute: "á", oacute: "ó", uacute: "ú", iacute: "í", ntilde: "ñ", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const strip = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : undefined;
}

function meta(html: string, key: string): string | undefined {
  const re = /<meta\b[^>]*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const tag = m[0];
    if ((attr(tag, "property") ?? attr(tag, "name"))?.toLowerCase() === key) return attr(tag, "content")?.trim() || undefined;
  }
  return undefined;
}

/** Inner HTML of the largest <tag>…</tag> block, or undefined. */
function largest(html: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  let best: string | undefined;
  for (let m = re.exec(html); m; m = re.exec(html)) if (!best || m[1].length > best.length) best = m[1];
  return best;
}

/** HTML → readable markdown. Exported for tests. */
export function htmlToText(html: string, base: string): { title: string; description?: string; text: string } {
  const title = strip(meta(html, "og:title") ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "") || new URL(base).hostname;
  const description = meta(html, "og:description") ?? meta(html, "description");

  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|select|button|form|object)\b[\s\S]*?<\/\1>/gi, " ");
  // The main content, when the page marks it.
  const main = largest(body, "article") ?? largest(body, "main") ?? /<div\b[^>]*(?:id|role)=["']?(?:main|content|mw-content-text)["']?[^>]*>([\s\S]*)/i.exec(body)?.[1];
  if (main && strip(main).length > 400) body = main;
  body = body.replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, " ")
    // Wikipedia-style clutter: reference markers, edit links, hidden bits.
    .replace(/<sup\b[^>]*class=["'][^"']*reference[\s\S]*?<\/sup>/gi, "")
    .replace(/<span\b[^>]*class=["'][^"']*mw-editsection[\s\S]*?<\/span>\s*<\/span>/gi, "")
    .replace(/<(span|div|p|ul|table)\b[^>]*(?:\shidden(?=[\s>=])|display:\s*none)[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const out = body
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, a: string, inner: string) => {
      const label = strip(inner);
      const href = attr(`<a ${a}>`, "href");
      if (!label) return " ";
      if (!href || href.startsWith("#") || /^javascript:/i.test(href)) return label;
      try {
        const u = new URL(href, base);
        if (u.protocol !== "http:" && u.protocol !== "https:") return label;
        return `[${label.replace(/[[\]]/g, "")}](${u.href.replace(/\)/g, "%29").replace(/ /g, "%20")})`;
      } catch { return label; }
    })
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, inner: string) => {
      const t = strip(inner);
      return t ? `\n\n${"#".repeat(Math.max(2, Math.min(4, Number(n) + 1)))} ${t}\n\n` : "\n\n";
    })
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|section|ul|ol|table|blockquote|pre|figure|dl)>/gi, "\n\n")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(tr|dt|dd|figcaption|li)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " · ")
    .replace(/<[^>]+>/g, "");

  const text = decodeEntities(out)
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l, i, a) => !(l === "-" || (l === "" && a[i - 1] === "")))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, description, text };
}

export async function pageText(raw: string): Promise<PageText> {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https pages can be read.");
  const key = url.href;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.page;

  // Say who we are first (Wikipedia and others ask for that); some sites only answer browsers, so try that next.
  const get = (ua: string) => fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(12_000),
    headers: { "user-agent": ua, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5", "accept-language": "en-US,en;q=0.9" },
  });
  let res = await get("AgenticOS-Reader/1.0 (personal learning tool)");
  if (res.status === 403 || res.status === 429 || res.status === 406) {
    void res.body?.cancel().catch(() => {});
    res = await get("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36");
  }
  if (res.status === 401 || res.status === 403 || res.status === 429) throw new Error("This site turns away readers like this one. Open it in a new window, or ask in the chat and the assistant will read it with its own browser.");
  if (!res.ok) throw new Error(`The site answered ${res.status}.`);
  const type = res.headers.get("content-type") ?? "";
  if (!/html|text\/plain|xml/i.test(type)) throw new Error(type.includes("pdf") ? "That's a PDF; open it in a new window to read it." : "That page isn't text.");

  // Read at most MAX_BYTES.
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      size += value.length;
      if (size >= MAX_BYTES) { void reader.cancel().catch(() => {}); break; }
    }
  }
  const html = new TextDecoder().decode(Buffer.concat(chunks));
  const finalUrl = res.url || url.href;
  const parsed = /text\/plain/i.test(type)
    ? { title: url.pathname.split("/").pop() || url.hostname, text: html.trim() }
    : htmlToText(html, finalUrl);
  const cut = parsed.text.length > MAX_TEXT;
  const text = cut ? `${parsed.text.slice(0, MAX_TEXT)}…` : parsed.text;
  const page: PageText = { url: finalUrl, title: parsed.title, description: "description" in parsed ? parsed.description : undefined, text, words: text.split(/\s+/).length, cut };
  cache.set(key, { at: Date.now(), page });
  if (cache.size > 40) cache.delete(cache.keys().next().value as string);
  return page;
}

/** Page text without links, trimmed to fit the assistant's instructions. */
export function forPrompt(p: PageText, max = 14_000): string {
  const plain = p.text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  return plain.length > max ? `${plain.slice(0, max)}\n…(the page goes on)` : plain;
}
