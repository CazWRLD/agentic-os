"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleDot, Crosshair, ExternalLink, ImagePlus, Link2, MessageSquare, Network, Pencil, Search, StickyNote, Trash2, Undo2, X } from "lucide-react";
import { applyIdeas, homePath, LEVELS, newIdeaId, pathOf, webUrl, type Idea, type IdeaMap, type IdeaOp } from "@/lib/maps/ideas";
import { layoutIdeas, TILE, type Layout } from "@/lib/maps/idea-layout";
import { useMap } from "@/lib/maps/use-map";
import { MapCanvas, type CanvasHandle } from "./canvas";
import { Field } from "./field";
import "./ideas.css";

type Shape = "ring" | "tree";
type Show = "all" | "image" | "link" | "note" | "unsorted";
type Lit = { nodes: Set<string>; edge: (from: string, to: string) => boolean; hits: Idea[] | null } | null;
const LEVEL_LABEL = { purpose: "Purpose", area: "Area", technique: "Technique", item: "Item" };
const NEXT_LABEL = { purpose: "area", area: "technique", technique: "note", item: "" };
const SHAPE_KEY = "aos.map.ideas.shape";

export function IdeaMapPage({ token, agent }: { token: string; agent: string }) {
  const { map, canUndo, error, saving, edit, undo, clearError } = useMap<IdeaMap, IdeaOp>("ideas", token, applyIdeas);
  const [shape, setShape] = useState<Shape>("ring");
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [isNew, setIsNew] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [purpose, setPurpose] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const canvas = useRef<CanvasHandle>(null);
  const files = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => { try { if (localStorage.getItem(SHAPE_KEY) === "tree") setShape("tree"); } catch { /* private window */ } }, []);
  const reshape = (s: Shape) => {
    setShape(s);
    try { localStorage.setItem(SHAPE_KEY, s); } catch { /* private window */ }
    requestAnimationFrame(() => requestAnimationFrame(() => canvas.current?.fit()));
  };

  const layout = useMemo(() => (map ? layoutIdeas(map, shape) : null), [map, shape]);
  const node = useMemo(() => map?.nodes.find((n) => n.id === picked) ?? null, [map, picked]);
  const loose = useMemo(() => map?.nodes.filter((n) => n.level === "item" && !n.in.length).length ?? 0, [map]);
  const pick = useCallback((id: string | null) => { setPicked(id); setIsNew(null); if (!id) setEditing(false); }, []);

  /** What stays lit: the picked card's path, or what the filters and search let through. Null = everything. */
  const lit = useMemo<Lit>(() => {
    if (!map) return null;
    if (node) {
      const { up, down } = pathOf(map, node.id);
      return { nodes: new Set([...up, ...down]), edge: (a, b) => (up.has(a) && up.has(b)) || (down.has(a) && down.has(b)), hits: null };
    }
    const words = find.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length && !purpose && show === "all") return null;
    const branch = purpose ? pathOf(map, purpose).down : null;
    const hits = map.nodes.filter((n) => {
      if (branch && !branch.has(n.id)) return false;
      if (show !== "all" && (n.level !== "item" || (show === "unsorted" ? n.in.length > 0 : n.kind !== show))) return false;
      const s = `${n.name} ${n.note} ${n.url ?? ""}`.toLowerCase();
      return words.every((w) => s.includes(w));
    });
    const nodes = new Set<string>();
    for (const h of hits) for (const id of pathOf(map, h.id).up) if (!branch || branch.has(id)) nodes.add(id);
    return { nodes, edge: (a, b) => nodes.has(a) && nodes.has(b), hits };
  }, [map, node, find, purpose, show]);
  const firstHit = () => {
    const hit = find.trim() && lit?.hits?.[0];
    if (hit) { pick(hit.id); canvas.current?.focus(hit.id); }
  };

  /* ---- Bringing things in ---- */
  const addImages = useCallback(async (list: File[], home?: string) => {
    setProblem(null);
    setBusy((b) => b + list.length);
    for (const f of list) {
      try {
        const r = await fetch("/api/maps/images", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: await shrink(f) });
        const j = (await r.json().catch(() => ({}))) as { image?: string; error?: string };
        if (!r.ok || !j.image) throw new Error(j.error || "That image didn't save.");
        const name = f.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim() || "Image";
        edit({ op: "add", kind: "image", image: j.image, name, ...(home ? { in: [home] } : {}) });
      } catch (e) {
        setProblem(`${f.name}: ${e instanceof TypeError ? "Dark Horse isn't answering." : (e as Error).message}`);
      } finally { setBusy((b) => b - 1); }
    }
  }, [edit, token]);

  const addText = useCallback((raw: string, home?: string) => {
    const t = raw.trim();
    if (!t) return;
    const where = home ? { in: [home] } : {};
    const url = /^\S+$/.test(t) ? webUrl(t) : null;
    if (url) edit({ op: "add", kind: "link", url, ...where });
    else edit({ op: "add", kind: "note", name: t.split("\n")[0].slice(0, 80), note: t, ...where });
  }, [edit]);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setOver(false);
    const home = (e.target as HTMLElement).closest<HTMLElement>("[data-technique]")?.dataset.technique;
    const dropped = [...e.dataTransfer.files];
    const images = dropped.filter((f) => f.type.startsWith("image/"));
    if (images.length) return void addImages(images, home);
    if (dropped.length) return setProblem("Drop images, links or text. Other files don't fit on this map.");
    const uri = e.dataTransfer.getData("text/uri-list").split("\n").find((l) => l && !l.startsWith("#"));
    addText(uri || e.dataTransfer.getData("text/plain"), home);
  };

  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea, [contenteditable]") || !e.clipboardData) return;
      const images = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
      const t = e.clipboardData.getData("text/plain");
      if (!images.length && !t.trim()) return;
      e.preventDefault();
      if (images.length) void addImages(images); else addText(t);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [addImages, addText]);

  const addUnder = (parent: Idea | null) => {
    const id = newIdeaId();
    const ok = edit(parent
      ? { op: "add", id, in: [parent.id], name: `New ${NEXT_LABEL[parent.level]}` }
      : { op: "add", id, level: "purpose", name: "New purpose" });
    if (ok) { setPicked(id); setIsNew(id); setEditing(true); }
  };

  const askLabel = loose ? `Sort ${loose} with ${agent}` : `Ask ${agent}`;
  const ask = () => router.push(`/chat?q=${encodeURIComponent(loose
    ? `Sort the ${loose} unsorted item${loose === 1 ? "" : "s"} on my Idea Map: look at each one, put it under the technique it shows best, and give it a short name and a one-line note on why it works. Add a new technique only if nothing fits.`
    : "Look at my Idea Map. Which techniques have no examples yet, and what should I look for to fill them?")}`);

  const message = error ?? problem;
  const panel = editing && node;
  return (
    <div className="map-page" data-side={panel ? "" : undefined} data-over={over ? "" : undefined}
      onDragOver={(e) => { e.preventDefault(); if (!over) setOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }} onDrop={onDrop}>
      {map && layout ? (
        <MapCanvas ref={canvas} storageKey="aos.map.ideas.view" label="Idea map" insetRight={panel ? 372 : 0} onBackground={() => pick(null)}>
          <Web map={map} layout={layout} shape={shape} picked={picked} lit={lit} token={token} onPick={pick} />
        </MapCanvas>
      ) : <div className="map-canvas" />}

      <div className="map-bar dense" data-no-kicker="">
        <h1>Idea Map</h1>
        <label className="map-search">
          <Search aria-hidden />
          <input value={find} onChange={(e) => { setFind(e.target.value); pick(null); }} placeholder="Find an idea" aria-label="Find on the map"
            onKeyDown={(e) => { if (e.key === "Escape") setFind(""); if (e.key === "Enter") firstHit(); }} />
          {lit?.hits && <span role="status">{lit.hits.length ? `${lit.hits.length} found` : "No match"}</span>}
        </label>
        <select className="map-select" value={purpose} onChange={(e) => { setPurpose(e.target.value); pick(null); }} aria-label="Purpose">
          <option value="">Every purpose</option>
          {map?.nodes.filter((n) => n.level === "purpose").map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
        </select>
        <select className="map-select" value={show} onChange={(e) => { setShow(e.target.value as Show); pick(null); }} aria-label="Kind of item">
          <option value="all">Everything</option><option value="image">Images</option><option value="link">Links</option><option value="note">Notes</option><option value="unsorted">Unsorted</option>
        </select>
        <div className="map-seg" role="group" aria-label="Layout">
          <button type="button" aria-pressed={shape === "ring"} onClick={() => reshape("ring")}><CircleDot />Ring</button>
          <button type="button" aria-pressed={shape === "tree"} onClick={() => reshape("tree")}><Network />Tree</button>
        </div>
        <button type="button" className="map-icon" disabled={!canUndo} onClick={() => void undo()} aria-label="Undo the last change" title="Undo the last change"><Undo2 /></button>
        <button type="button" className="map-icon" onClick={() => files.current?.click()} aria-label="Add images" title="Add images (or drop or paste them anywhere)"><ImagePlus /></button>
        <input ref={files} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={(e) => { void addImages([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <button type="button" className="map-ask" onClick={ask} aria-label={askLabel}><MessageSquare /><span>{askLabel}</span></button>
        <span className="map-state" role="status">{!map ? "Loading" : busy ? `Adding ${busy}` : saving ? "Saving" : "Saved"}</span>
      </div>

      {message && <div className="map-note dense" role="alert"><span>{message}</span><button type="button" className="map-icon" onClick={() => { clearError(); setProblem(null); }} aria-label="Dismiss"><X /></button></div>}
      {over && <div className="im-over" aria-hidden><p>Drop it on a technique, or anywhere to sort later</p></div>}
      {map && !node && !over && !map.nodes.some((n) => n.level === "item") && <p className="im-hint">Drop images, links or text here, or paste them with Ctrl V.</p>}
      {map && !node && <button type="button" className="map-btn im-new dense" onClick={() => addUnder(null)}>+ Purpose</button>}

      {map && node && !editing && (
        <PathCard map={map} node={node} token={token} hue={layout?.spots.get(node.id)?.hue ?? -1} onPick={pick} onEdit={() => { setEditing(true); requestAnimationFrame(() => canvas.current?.focus(node.id)); }} onFocus={() => canvas.current?.focus(node.id)} />
      )}
      {map && panel && (
        <IdeaPanel key={node.id} map={map} node={node} isNew={isNew === node.id} token={token} edit={edit} onPick={pick} onAdd={addUnder} onClose={() => setEditing(false)} onFocus={() => canvas.current?.focus(node.id)} />
      )}
    </div>
  );
}

/** Big pictures are scaled to 1600 px before they're sent, so a full map stays quick to draw. */
async function shrink(f: File): Promise<Blob> {
  if (f.type === "image/gif" || f.size < 400_000) return f;
  try {
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/webp", 0.86));
    return out && out.size < f.size ? out : f;
  } catch { return f; }
}

function Picture({ n, token, className }: { n: Idea; token: string; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a local file behind the token
  return <img className={className} src={`/api/maps/images/${n.image}?t=${encodeURIComponent(token)}`} alt={n.name} loading="lazy" decoding="async" draggable={false} />;
}

const Web = memo(function Web({ map, layout, shape, picked, lit, token, onPick }: {
  map: IdeaMap; layout: Layout; shape: Shape; picked: string | null; token: string; onPick: (id: string) => void; lit: Lit;
}) {
  return (
    <div className="im dense" style={{ width: layout.width, height: layout.height }}>
      <svg key={shape} width={layout.width} height={layout.height} aria-hidden>
        {layout.edges.map((e) => {
          const on = lit?.edge(e.from, e.to);
          return <path key={`${e.from}>${e.to}`} d={e.d} stroke={`hsl(${e.hue} 72% 62%)`} strokeDasharray={e.extra ? "7 7" : undefined} data-dim={lit && !on ? "" : undefined} data-lit={on ? "" : undefined} />;
        })}
      </svg>
      {layout.unsorted && <p className="im-loose" style={{ left: layout.unsorted.x, top: layout.unsorted.y }}>Unsorted</p>}
      {map.nodes.map((n) => {
        const s = layout.spots.get(n.id);
        if (!s) return null;
        return (
          <button key={n.id} type="button" className={`im-node im-${n.level}`} data-node={n.id} data-kind={n.kind} data-technique={n.level === "technique" ? n.id : undefined}
            data-on={picked === n.id ? "" : undefined} data-dim={lit && !lit.nodes.has(n.id) ? "" : undefined} title={n.note ? `${n.name}: ${n.note}`.slice(0, 200) : n.name}
            style={{ transform: `translate(${s.x}px, ${s.y}px) translate(-50%, -50%)`, "--h": s.hue < 0 ? 220 : s.hue, "--tile": `${TILE}px` } as React.CSSProperties}
            onClick={(e) => { e.stopPropagation(); onPick(n.id); }}>
            {n.image ? <Picture n={n} token={token} /> : <>{n.kind === "link" && <Link2 aria-hidden />}{n.kind === "note" && <StickyNote aria-hidden />}<span>{n.name}</span></>}
          </button>
        );
      })}
    </div>
  );
});

function PathCard({ map, node, token, hue, onPick, onEdit, onFocus }: { map: IdeaMap; node: Idea; token: string; hue: number; onPick: (id: string | null) => void; onEdit: () => void; onFocus: () => void }) {
  return (
    <aside className="im-path dense" aria-label="Path" style={{ "--h": hue < 0 ? 220 : hue } as React.CSSProperties}>
      {node.image && <Picture n={node} token={token} className="im-big" />}
      <ol>
        {homePath(map, node.id).map((n) => <li key={n.id} data-on={n.id === node.id ? "" : undefined}><button type="button" onClick={() => onPick(n.id)}><small>{LEVEL_LABEL[n.level]}</small>{n.name}</button></li>)}
      </ol>
      {node.level === "item" && !node.in.length && <p>Not sorted yet</p>}
      {node.note && <p>{node.note}</p>}
      <div className="map-actions">
        <button type="button" className="map-btn" onClick={onEdit}><Pencil />Edit</button>
        <button type="button" className="map-btn" onClick={onFocus}><Crosshair />Show</button>
        {node.url && <a className="map-btn" href={node.url} target="_blank" rel="noreferrer noopener"><ExternalLink />Open</a>}
        <button type="button" className="map-icon" onClick={() => onPick(null)} aria-label="Close"><X /></button>
      </div>
    </aside>
  );
}

function IdeaPanel({ map, node, isNew, token, edit, onPick, onAdd, onClose, onFocus }: {
  map: IdeaMap; node: Idea; isNew: boolean; token: string; edit: (...ops: IdeaOp[]) => boolean;
  onPick: (id: string | null) => void; onAdd: (parent: Idea) => void; onClose: () => void; onFocus: () => void;
}) {
  const above = LEVELS[LEVELS.indexOf(node.level) - 1];
  const an = above === "area" ? "an area" : `a ${above}`;
  const label = (n: Idea) => homePath(map, n.id).map((p) => p.name).join(" › ");
  const set = (up: string[]) => edit({ op: "update", id: node.id, in: up });
  return (
    <aside className="map-side dense" aria-label={`Edit ${node.name}`} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <header>
        <span>{LEVEL_LABEL[node.level]}</span>
        <button type="button" className="map-icon" onClick={onFocus} aria-label="Show it on the map" title="Show it on the map"><Crosshair /></button>
        <button type="button" className="map-icon" onClick={onClose} aria-label="Close"><X /></button>
      </header>
      <div className="map-side-body">
        {node.image && <Picture n={node} token={token} className="im-big" />}
        <Field label="Name" value={node.name} required autoFocus={isNew} onSave={(name) => edit({ op: "update", id: node.id, name })} />
        <Field label="Note" hint={node.level === "item" ? "why it works" : undefined} value={node.note} multiline onSave={(note) => edit({ op: "update", id: node.id, note })} />
        {(node.kind === "link" || node.kind === "image") && <Field label="Link" value={node.url ?? ""} required={node.kind === "link"} onSave={(url) => edit({ op: "update", id: node.id, url })} />}
        {above && (
          <div className="map-field">
            <span>Sits under<small> · the first is its home</small></span>
            {node.in.map((p) => {
              const up = map.nodes.find((n) => n.id === p);
              return up && (
                <div key={p} className="im-up">
                  <button type="button" onClick={() => onPick(p)}>{label(up)}</button>
                  {(node.level === "item" || node.in.length > 1) && <button type="button" className="map-icon" onClick={() => set(node.in.filter((x) => x !== p))} aria-label={`Take it out of ${up.name}`}><X /></button>}
                </div>
              );
            })}
            <select value="" onChange={(e) => { if (e.target.value) set([...node.in, e.target.value]); }} aria-label={`Put it under ${an}`}>
              <option value="">{node.in.length ? "Also put it under…" : `Pick ${an}…`}</option>
              {map.nodes.filter((o) => o.level === above && !node.in.includes(o.id)).map((o) => <option key={o.id} value={o.id}>{label(o)}</option>)}
            </select>
          </div>
        )}
        {node.level !== "item" && (
          <div className="map-field">
            <span>Inside</span>
            <div className="map-list">
              {map.nodes.filter((k) => k.in.includes(node.id)).map((k) => <button key={k.id} type="button" onClick={() => onPick(k.id)}>{k.name}</button>)}
              <button type="button" className="map-add" onClick={() => onAdd(node)}>+ Add {node.level === "purpose" ? "an" : "a"} {NEXT_LABEL[node.level]}</button>
            </div>
          </div>
        )}
        <div className="map-actions">
          <button type="button" className="map-btn map-danger" title={node.level === "item" ? "Undo brings it back" : "What's under it goes too; items stay, unsorted. Undo brings it all back."}
            onClick={() => { if (edit({ op: "delete", id: node.id })) onPick(null); }}><Trash2 />Delete</button>
        </div>
      </div>
    </aside>
  );
}
