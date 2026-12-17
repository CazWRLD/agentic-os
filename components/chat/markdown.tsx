"use client";

import { DecisionCard, HandoffCard, RefChip, ThreadCard, isRefHref } from "./ref-chip";
import { Fragment, type ReactNode } from "react";
import { Box } from "lucide-react";
import { MODEL_EVENT, parseModelBlock, type OpenModelDetail } from "@/lib/learn3d/chat-block";

/**
 * Small streaming-safe markdown renderer for chat replies.
 *
 * Builds React elements (never raw HTML), so whatever Hermes writes can't
 * inject markup. Handles what replies actually use: headings, paragraphs,
 * lists, quotes, fenced code, tables, inline code, bold, italics and links.
 * An unclosed ``` fence mid-stream renders as an open code block.
 *
 * http(s) links call onLink so the Chat page can open them in its browser
 * panel; Ctrl/Cmd-click still opens a normal new tab.
 */
export function Markdown({ text, onLink }: { text: string; onLink?: (url: string) => void }) {
  return <div className="chat-md space-y-2.5 text-sm leading-relaxed">{blocks(text, onLink)}</div>;
}

type LinkFn = ((url: string) => void) | undefined;

function blocks(src: string, onLink: LinkFn): ReactNode[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;
  const k = () => key++;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code
    const fence = /^\s*(```|~~~)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      const closed = i < lines.length;
      i++; // closing fence (or end of a still-streaming block)
      // A task the assistant handed to a project: a card, not code.
      if (fence[2] === "handoff") out.push(<HandoffCard key={k()} body={body.join("\n")} />);
      // A thread the assistant started (or sent more work to), and a choice it needs from you.
      else if (fence[2] === "thread") out.push(<ThreadCard key={k()} body={body.join("\n")} />);
      else if (fence[2] === "decision") out.push(<DecisionCard key={k()} body={body.join("\n")} />);
      // A 3D model for the Learning Station: a card with an Open button, not a wall of JSON.
      else if (fence[2] === "model3d") out.push(<ModelCard key={k()} body={body.join("\n")} closed={closed} />);
      else out.push(<CodeBlock key={k()} lang={fence[2]} code={body.join("\n")} />);
      continue;
    }

    if (!line.trim()) { i++; continue; }

    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const cls = level <= 2 ? "text-base font-semibold mt-3" : "text-sm font-semibold mt-2";
      out.push(<p key={k()} role="heading" aria-level={level} className={cls}>{inline(h[2], onLink)}</p>);
      i++;
      continue;
    }

    if (/^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/.test(line)) { out.push(<hr key={k()} className="border-[hsl(var(--border-default))]" />); i++; continue; }

    // Table: header row, then a |---| separator
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const row = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = row(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(row(lines[i++]));
      out.push(
        <div key={k()} className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead><tr>{head.map((c, j) => <th key={j} className="border-b border-[hsl(var(--border-default))] px-2 py-1 text-left font-semibold">{inline(c, onLink)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j} className="border-b border-[hsl(var(--border-default))]/50 px-2 py-1 align-top">{inline(c, onLink)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(<blockquote key={k()} className="border-l-2 border-[hsl(var(--border-default))] pl-3 text-[hsl(var(--fg-dim))]">{blocks(q.join("\n"), onLink)}</blockquote>);
      continue;
    }

    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
    if (li.test(line)) {
      const ordered = /\d/.test(li.exec(line)![2]);
      const items: string[] = [];
      while (i < lines.length && (li.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const m = li.exec(lines[i]);
        if (m) items.push(m[3]);
        else items[items.length - 1] += " " + lines[i].trim();
        i++;
      }
      const Tag = ordered ? "ol" : "ul";
      out.push(
        <Tag key={k()} className={`${ordered ? "list-decimal" : "list-disc"} space-y-1 pl-5`}>
          {items.map((it, j) => <li key={j}>{inline(it.replace(/^\[( |x)\]\s*/i, (_, x) => (x.trim() ? "☑ " : "☐ ")), onLink)}</li>)}
        </Tag>,
      );
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>|([-*+]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(<p key={k()} className="whitespace-pre-wrap break-words">{inline(para.join("\n"), onLink)}</p>);
  }
  return out;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  return (
    <div className="group relative overflow-hidden rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--border-default))]/15">
      <div className="flex items-center justify-between border-b border-[hsl(var(--border-default))] px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-[hsl(var(--fg-dim))]">
        <span>{lang || "text"}</span>
        <button type="button" onClick={() => void navigator.clipboard?.writeText(code)} className="opacity-0 transition-opacity hover:text-[hsl(var(--fg-secondary))] group-hover:opacity-100">
          Copy
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-xs leading-relaxed"><code>{code}</code></pre>
    </div>
  );
}

// Inline: `code`, **bold**, *italic* / _italic_, [text](url), bare URLs.
const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\((?:https?:\/\/|\/|project:|chat:)[^)\s]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]])|((?:^|(?<=[\s(]))[*_][^*_\s][^*_\n]*[*_](?=[\s).,;:!?]|$))/g;

function inline(s: string, onLink: LinkFn): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index! > last) out.push(s.slice(last, m.index));
    const t = m[0];
    if (m[1]) out.push(<code key={n++} className="rounded bg-[hsl(var(--border-default))]/50 px-1 py-0.5 font-mono text-[0.85em]">{t.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={n++}>{inline(t.slice(2, -2), onLink)}</strong>);
    else if (m[3]) {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      out.push(<A key={n++} href={lm[2]} onLink={onLink}>{inline(lm[1], onLink)}</A>);
    } else if (m[4]) out.push(<A key={n++} href={t} onLink={onLink}>{t}</A>);
    else if (m[5]) out.push(<em key={n++}>{t.slice(1, -1)}</em>);
    last = m.index! + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return <Fragment>{out}</Fragment>;
}

function A({ href, onLink, children }: { href: string; onLink: LinkFn; children: ReactNode }) {
  // A project or task the assistant mentions: a chip with a live status card on hover.
  if (isRefHref(href)) return <RefChip href={href}>{children}</RefChip>;
  const external = /^https?:\/\//.test(href);
  return (
    <a
      href={href}
      target={external ? "_blank" : undefined}
      rel="noreferrer"
      onClick={(e) => {
        if (!external || !onLink || e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        onLink(href);
      }}
      title={external && onLink ? `${href}\nClick to open in the browser panel. Ctrl-click for a new tab.` : href}
      className="text-cyan-400 underline decoration-cyan-400/40 underline-offset-2 hover:decoration-cyan-400"
    >
      {children}
    </a>
  );
}

function ModelCard({ body, closed }: { body: string; closed: boolean }) {
  const m = parseModelBlock(body);
  if (!m) {
    if (!closed) return <p className="flex items-center gap-2 rounded-lg border border-[#1d4d33] bg-[#060a08] px-3 py-2 font-mono text-xs text-[#4f9b72]"><Box className="h-3.5 w-3.5 animate-pulse text-[#39ff88]" /> Building a 3D model…</p>;
    return <CodeBlock lang="model3d (couldn't read this model)" code={body} />;
  }
  const open = () => window.dispatchEvent(new CustomEvent<OpenModelDetail>(MODEL_EVENT, { detail: m.scene ? { scene: m.scene } : { id: m.id } }));
  return (
    <div className="flex items-center gap-3 rounded-lg border border-[#1d4d33] bg-[#060a08] px-3 py-2 font-mono text-xs">
      <Box className="h-5 w-5 shrink-0 text-[#39ff88]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-[#39ff88]">{m.title}</span>
        <span className="text-[10px] text-[#4f9b72]">{m.scene ? `3D model · ${m.parts} parts · ${m.steps} steps` : "3D model"}</span>
      </span>
      <button type="button" onClick={open} className="dense rounded border border-[#39ff88]/60 px-2 py-1 text-[11px] text-[#39ff88] hover:bg-[#39ff88]/10">Open in 3D</button>
    </div>
  );
}
