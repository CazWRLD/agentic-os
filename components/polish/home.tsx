"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, Link2, WandSparkles } from "lucide-react";
import { Fit, Frame } from "./frame";
import "./polish.css";

export type HomeItem = { id: string; title: string; steps: number; width: number; height: number; shot: boolean; before?: string; after?: string };

export function PolishHome({ token, agent, items }: { token: string; agent: string; items: HomeItem[] }) {
  const router = useRouter();
  const pick = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");

  const start = useCallback(async (url: string, body: BodyInit, type: string) => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type }, body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "That didn't save.");
      router.push(`/polish/${j.polish.id}`);
    } catch (e) { setBusy(false); setError(e instanceof TypeError ? "Dark Horse isn't answering." : (e as Error).message); }
  }, [router, token]);

  const addFile = useCallback(async (f: File) => {
    const title = f.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ");
    if (/html/.test(f.type) || /\.html?$/i.test(f.name)) return start("/api/polish", JSON.stringify({ title, html: await f.text() }), "application/json");
    let size = {};
    try { const b = await createImageBitmap(f); size = { width: String(b.width), height: String(b.height) }; b.close(); } catch { /* the server says what's wrong with it */ }
    return start(`/api/polish?${new URLSearchParams({ title, ...size })}`, f, "application/octet-stream");
  }, [start]);

  const addText = useCallback((raw: string) => {
    const t = raw.trim();
    if (!t) return;
    if (/^https?:\/\/\S+$/i.test(t)) void start("/api/polish", JSON.stringify({ url: t }), "application/json");
    else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t)) void start("/api/polish", JSON.stringify({ url: `https://${t}` }), "application/json");
    else if (/<[a-z!][\s\S]*>/i.test(t)) void start("/api/polish", JSON.stringify({ title: /<title[^>]*>([^<]+)/i.exec(t)?.[1], html: t }), "application/json");
    else setError("Paste a link or a page's HTML, or drop a screenshot.");
  }, [start]);

  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files[0];
      if (f) { e.preventDefault(); void addFile(f); return; }
      if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
      addText(e.clipboardData?.getData("text") ?? "");
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [addFile, addText]);

  return (
    <div className="po-home">
      <header>
        <h1>Polish</h1>
        <p>Give {agent} a rough screen. Get it back finished, one step at a time, with the reason for each change.</p>
      </header>
      <section className="po-drop" data-over={over || undefined} aria-busy={busy}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) void addFile(f); else addText(e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text")); }}>
        <button type="button" className="po-main" disabled={busy} onClick={() => pick.current?.click()}><ImagePlus />{busy ? "Saving…" : "Choose a screenshot"}</button>
        <input ref={pick} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,.html,.htm" onChange={(e) => { const f = e.target.files?.[0]; if (f) void addFile(f); e.target.value = ""; }} />
        <span>or drop one here</span>
        <form onSubmit={(e) => { e.preventDefault(); addText(typed); }}>
          <Link2 /><input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Paste a link or a page's HTML" aria-label="Link or HTML" />
          <button type="submit" className="po-btn" disabled={busy || !typed.trim()}>Start</button>
        </form>
        {error && <p role="alert">{error}</p>}
      </section>
      <ul className="po-list">
        {items.map((p) => (
          <li key={p.id}>
            <Link href={`/polish/${p.id}`} className="po-card">
              <div className="po-thumb">
                {p.before !== undefined && p.after !== undefined ? (
                  <Fit width={p.width} height={p.height} byWidth>
                    <Frame html={p.after} width={p.width} height={p.height} title="" hidden />
                    {p.steps > 0 && <Frame html={p.before} width={p.width} height={p.height} title="" hidden style={{ clipPath: "inset(0 50% 0 0)" }} />}
                  </Fit>
                ) : p.shot ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/polish/${p.id}?as=shot&t=${encodeURIComponent(token)}`} alt="" />
                ) : <WandSparkles />}
              </div>
              <strong>{p.title}</strong>
              <span>{p.steps ? `${p.steps} step${p.steps === 1 ? "" : "s"}` : "Not polished yet"}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
