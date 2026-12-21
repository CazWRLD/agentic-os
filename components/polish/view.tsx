"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, Columns2, Copy, Download, MessageSquare, Pause, Play, Trash2 } from "lucide-react";
import type { Polish, Step } from "@/lib/polish/types";
import { MEASURES, measure, type Measure } from "@/lib/polish/measure";
import { Fit, Frame } from "./frame";
import "./polish.css";

type Box = { x: number; y: number; w: number; h: number };
const HOLD = 2600;

export function PolishView({ id, token, agent }: { id: string; token: string; agent: string }) {
  const router = useRouter();
  const [polish, setPolish] = useState<Polish | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [compare, setCompare] = useState(false);
  const [split, setSplit] = useState(50);
  const [hot, setHot] = useState<number | null>(null);
  const [fresh, setFresh] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sure, setSure] = useState(false);
  const [measured, setMeasured] = useState<Record<number, Measure>>({});
  const [boxes, setBoxes] = useState<Record<number, (Box | null)[]>>({});
  const seen = useRef<{ rev?: number; count: number }>({ count: 0 });

  const headers = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/polish/${id}${seen.current.rev ? `?rev=${seen.current.rev}` : ""}`, { headers, cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Couldn't open this polish.");
      setError(null);
      if (j.same) return;
      const next = j.steps as Step[], was = seen.current;
      setPolish(j.polish); setSteps(next);
      // Open on the finished screen; when a new step arrives while you watch, go to it.
      if (was.rev === undefined || next.length > was.count) setAt(Math.max(0, next.length - 1));
      seen.current = { rev: j.polish.rev, count: next.length };
    } catch (e) { setError(e instanceof TypeError ? "Dark Horse isn't answering." : (e as Error).message); }
  }, [headers, id]);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 2500);
    return () => clearInterval(t);
  }, [load]);

  const last = steps.length - 1;
  const go = useCallback((n: number) => { setHot(null); setAt(Math.min(last, Math.max(0, n))); }, [last]);
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => (at >= last ? setPlaying(false) : setAt(at + 1)), at === 0 ? 1200 : HOLD);
    return () => clearTimeout(t);
  }, [playing, at, last]);
  useEffect(() => {
    setFresh(playing);
    if (!playing) return;
    const t = setTimeout(() => setFresh(false), HOLD - 700);
    return () => clearTimeout(t);
  }, [playing, at]);
  const play = useCallback(() => { setCompare(false); setHot(null); if (!playing && at >= last) setAt(0); setPlaying(!playing); }, [at, last, playing]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (last < 1 || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowRight") { setPlaying(false); go(at + 1); } else if (e.key === "ArrowLeft") { setPlaying(false); go(at - 1); } else if (e.key === " " && !(e.target as HTMLElement).closest("button, a")) play(); else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [at, go, last, play]);

  const ready = useCallback((n: number, step: Step, d: Document) => {
    setMeasured((m) => ({ ...m, [n]: measure(d) }));
    setBoxes((b) => ({ ...b, [n]: step.changes.map((c) => {
      if (!c.at) return null;
      try { const r = d.querySelector(c.at)?.getBoundingClientRect(); return r?.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; } catch { return null; }
    }) }));
  }, []);

  const ask = () => router.push(`/chat?q=${encodeURIComponent(last > 0
    ? `Look at my polish "${polish?.title}" (${id}) in Polish and tell me what you would still improve. Change it only after I say yes.`
    : `Polish the screen "${polish?.title}" (${id}) in Polish. Follow the Polish rules and save each step as you finish it.`)}`);
  const copy = async () => { try { await navigator.clipboard.writeText(steps[at].html); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { setError("The browser didn't allow copying. Use Download instead."); } };
  const download = () => {
    const a = document.createElement("a"), url = URL.createObjectURL(new Blob([steps[at].html], { type: "text/html" }));
    a.href = url; a.download = `${(polish?.title ?? "screen").replace(/[^\w]+/g, "-").toLowerCase()}-${at}.html`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const del = async () => {
    const r = await fetch(`/api/polish/${id}`, { method: "DELETE", headers }).catch(() => null);
    if (r?.ok) router.push("/polish"); else setError("That didn't delete.");
  };

  if (!polish) return <div className="po-page po-wait">{error ? <p role="alert">{error} <Link href="/polish">Back to Polish</Link></p> : <p>Opening…</p>}</div>;
  const step = steps[at], before = measured[0], now = measured[at];
  const marks = !compare && (hot !== null || fresh) ? (boxes[at] ?? []) : [];
  const { width, height } = polish;
  const remove = <button type="button" className="po-del" onClick={() => (sure ? void del() : setSure(true))} onBlur={() => setSure(false)}><Trash2 />{sure ? "Press again to delete" : "Delete"}</button>;

  return (
    <div className="po-page">
      <header className="po-bar" data-no-kicker="">
        <Link href="/polish" className="po-icon" aria-label="Back to Polish"><ArrowLeft /></Link>
        <h1>{polish.title}</h1>
        {last > 0 && <>
          <button type="button" className="po-btn" aria-pressed={compare} onClick={() => { setPlaying(false); setCompare(!compare); if (at === 0) setAt(last); }}><Columns2 /><span>Compare</span></button>
          <button type="button" className="po-btn" onClick={copy}>{copied ? <Check /> : <Copy />}<span>{copied ? "Copied" : "Copy code"}</span></button>
          <button type="button" className="po-icon" onClick={download} aria-label="Download this version"><Download /></button>
        </>}
        {!polish.sample && <button type="button" className="po-main" onClick={ask} aria-label={last > 0 ? `Ask ${agent}` : `Polish with ${agent}`}><MessageSquare /><span>{last > 0 ? `Ask ${agent}` : `Polish with ${agent}`}</span></button>}
      </header>
      {error && <p className="po-error" role="alert">{error}</p>}

      <div className="po-body" data-empty={!step || undefined}>
        <section className="po-stage" aria-label="The screen">
          {step ? (
            <Fit width={width} height={height}>
              {steps.map((s, n) => <Frame key={n} html={s.html} width={width} height={height} title={`${n}. ${s.name}`} hidden={n !== at} onReady={(d) => ready(n, s, d)}
                style={compare && n === 0 ? { zIndex: 3, clipPath: `inset(0 ${100 - split}% 0 0)` } : { opacity: n === at ? 1 : 0, zIndex: n === at ? 2 : 1 }} />)}
              {marks.map((b, i) => b && (hot === null || hot === i) && (
                <div key={`${at}-${i}`} className="po-mark" style={{ left: `${(b.x / width) * 100}%`, top: `${(b.y / height) * 100}%`, width: `${(b.w / width) * 100}%`, height: `${(b.h / height) * 100}%` }}>
                  {(step.changes[i].to || step.changes[i].from) && <span data-below={b.y < 40 || undefined}>{step.changes[i].from && <s>{step.changes[i].from}</s>}{step.changes[i].to}</span>}
                </div>
              ))}
              {compare && <>
                <div className="po-split" style={{ left: `${split}%` }}><i /></div>
                <input className="po-slide" type="range" min={0} max={100} step={0.5} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label="Before and after" />
                <em className="po-tag" data-left="">Before</em><em className="po-tag">{step.name}</em>
              </>}
            </Fit>
          ) : (
            <div className="po-empty">
              {polish.source.image && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/polish/${id}?as=shot&t=${encodeURIComponent(token)}`} alt={`Screenshot of ${polish.title}`} />
              )}
              {polish.source.url && <a href={polish.source.url} target="_blank" rel="noreferrer">{polish.source.url}</a>}
              <p>Press “Polish with {agent}”, then send the message. Each step shows up here as it&apos;s finished.</p>
              {remove}
            </div>
          )}
        </section>

        {step && (
          <aside className="po-side">
            <h2>{at === 0 ? "How it started" : step.name}</h2>
            {at === 0 && <p className="po-quiet">{last > 0 ? "Press play to watch each step." : `Press “Polish with ${agent}” to start.`}</p>}
            {step.changes.length > 0 && (
              <ol onMouseLeave={() => setHot(null)}>
                {step.changes.map((c, i) => (
                  <li key={i}>
                    <button type="button" onMouseEnter={() => setHot(i)} onFocus={() => setHot(i)} onBlur={() => setHot(null)} onClick={() => setHot(i)}>
                      <strong>{c.what}</strong>
                      {(c.from || c.to) && <span className="po-from">{c.from && <s>{c.from}</s>}{c.from && c.to && " → "}{c.to}</span>}
                      {c.why && <small>{c.why}</small>}
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {now && before && (
              <table>
                <caption>Counted on the screen</caption>
                <thead><tr><th scope="col"><span className="sr-only">What</span></th><th scope="col">{at ? "Before" : "Now"}</th>{at > 0 && <th scope="col">Now</th>}</tr></thead>
                <tbody>{MEASURES.map(([k, label]) => (
                  <tr key={k}><th scope="row">{label}</th><td>{before[k]}</td>{at > 0 && <td data-better={now[k] < before[k] || undefined} data-worse={now[k] > before[k] || undefined}>{now[k]}</td>}</tr>
                ))}</tbody>
              </table>
            )}
            {remove}
          </aside>
        )}
      </div>

      {last > 0 && (
        <nav className="po-steps" aria-label="Steps">
          <button type="button" className="po-play" onClick={play} aria-label={playing ? "Pause" : "Play the steps"}>{playing ? <Pause /> : <Play />}</button>
          <ol>{steps.map((s, n) => (
            <li key={n}><button type="button" aria-current={n === at ? "step" : undefined} data-done={n <= at || undefined} onClick={() => { setPlaying(false); go(n); }}>{s.name}</button></li>
          ))}</ol>
        </nav>
      )}
    </div>
  );
}
