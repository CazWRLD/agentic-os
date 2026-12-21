"use client";
import { memo, useCallback, useMemo, useRef, useState, type DragEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Crosshair, GripVertical, MessageSquare, Plus, Search, Trash2, Undo2, X } from "lucide-react";
import { applyBusiness, findCard, newId, type BusinessMap, type BusinessOp, type Department, type Found, type System } from "@/lib/maps/business";
import { useMap } from "@/lib/maps/use-map";
import { MapCanvas, type CanvasHandle } from "./canvas";
import { Field } from "./field";

const HUES = [212, 145, 32, 278, 48, 340, 188, 8];
const hueOf = (s: string) => [...s.toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const DRAG = "application/x-dh-card";

export function BusinessMapPage({ token, agent }: { token: string; agent: string }) {
  const { map, canUndo, error, saving, edit, undo, clearError } = useMap<BusinessMap, BusinessOp>("business", token, applyBusiness);
  const [picked, setPicked] = useState<string | null>(null);
  const [isNew, setIsNew] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const canvas = useRef<CanvasHandle>(null);
  const router = useRouter();

  const pick = useCallback((id: string | null) => { setPicked(id); setIsNew(null); }, []);
  const add = useCallback((parent: string, what: "d" | "s" | "p") => {
    const id = newId(what);
    if (edit({ op: "add", in: parent, id, name: { d: "New department", s: "New system", p: "New procedure" }[what] })) { setPicked(id); setIsNew(id); }
  }, [edit]);

  const hits = useMemo(() => (map && find.trim() ? search(map, find) : null), [map, find]);
  const found = useMemo<Found | null>(() => {
    if (!map || !picked || picked === "company") return null;
    try { return findCard(map, picked); } catch { return null; }
  }, [map, picked]);
  const open = picked === "company" || !!found;

  const ask = () => {
    const what = found
      ? `Look at the "${found.card.name}" ${found.kind} on my Business Map (id ${found.card.id}) and help me fill it in.`
      : "Look at my Business Map and help me fill it in for my company.";
    router.push(`/chat?q=${encodeURIComponent(`${what} Start by asking me what you need to know, then put my answers on the map.`)}`);
  };

  return (
    <div className="map-page" data-side={open ? "" : undefined}>
      {map ? (
        <MapCanvas ref={canvas} storageKey="aos.map.business.view" label="Business map" insetRight={open ? 372 : 0} onBackground={() => pick(null)}>
          <Board map={map} picked={picked} hits={hits} onPick={pick} onAdd={add} edit={edit} />
        </MapCanvas>
      ) : <div className="map-canvas" />}

      <div className="map-bar dense" data-no-kicker="">
        <h1>Business Map</h1>
        <label className="map-search">
          <Search aria-hidden />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a card, tool or step" aria-label="Find on the map"
            onKeyDown={(e) => { if (e.key === "Escape") setFind(""); if (e.key === "Enter" && hits?.size) { const id = [...hits][0]; pick(id); requestAnimationFrame(() => canvas.current?.focus(id)); } }} />
          {hits && <span role="status">{hits.size ? `${hits.size} found` : "No match"}</span>}
        </label>
        <button type="button" className="map-icon" disabled={!canUndo} onClick={() => void undo()} aria-label="Undo the last change" title="Undo the last change"><Undo2 /></button>
        <span className="map-state" role="status">{!map ? "Loading" : saving ? "Saving" : "Saved"}</span>
        <button type="button" className="map-ask" onClick={ask} aria-label={`Ask ${agent} to fill it in`}><MessageSquare /><span>Fill in with {agent}</span></button>
      </div>

      {error && <div className="map-note dense" role="alert"><span>{error}</span><button type="button" className="map-icon" onClick={clearError} aria-label="Dismiss"><X /></button></div>}

      {map && open && (
        <SidePanel key={picked} map={map} found={found} isNew={isNew === picked} edit={edit} onPick={pick} onAdd={add}
          onFocus={() => picked && canvas.current?.focus(picked)} />
      )}
    </div>
  );
}

/** Ids of the cards whose own words match, in map order. */
function search(map: BusinessMap, q: string): Set<string> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (...t: string[]) => { const s = t.join(" ").toLowerCase(); return words.every((w) => s.includes(w)); };
  const out = new Set<string>();
  if (has(map.company.name, map.company.purpose)) out.add("company");
  for (const d of map.departments) {
    if (has(d.name, ...d.strategy)) out.add(d.id);
    for (const s of d.systems) {
      if (has(s.name, ...s.tools)) out.add(s.id);
      for (const p of s.procedures) if (has(p.name, ...p.steps)) out.add(p.id);
    }
  }
  return out;
}

type BoardProps = { map: BusinessMap; picked: string | null; hits: Set<string> | null; onPick: (id: string) => void; onAdd: (parent: string, what: "d" | "s" | "p") => void; edit: (...ops: BusinessOp[]) => boolean };

const Board = memo(function Board({ map, picked, hits, onPick, onAdd, edit }: BoardProps) {
  const [drop, setDrop] = useState<string | null>(null);
  const dragging = useRef<{ id: string; kind: "department" | "system" } | null>(null);
  const click = (id: string) => (e: React.MouseEvent) => { e.stopPropagation(); onPick(id); };
  const flags = (id: string, inside: string[] = []) => ({
    "data-node": id,
    "data-on": picked === id ? "" : undefined,
    "data-dim": hits && !hits.has(id) && !inside.some((x) => hits.has(x)) ? "" : undefined,
  });

  const grab = (id: string, kind: "department" | "system") => (e: DragEvent) => {
    dragging.current = { id, kind };
    e.dataTransfer.setData(DRAG, id);
    e.dataTransfer.effectAllowed = "move";
    const card = (e.currentTarget as HTMLElement).parentElement;
    if (card) e.dataTransfer.setDragImage(card, 20, 16);
  };
  const end = () => { dragging.current = null; setDrop(null); };
  /** Lets a card land here: before `beforeId` when given, else at the end of `to`. */
  const target = (kind: "department" | "system", mark: string, to: string, beforeId?: string) => ({
    onDragOver: (e: DragEvent) => { if (dragging.current?.kind !== kind) return; e.preventDefault(); e.stopPropagation(); if (drop !== mark) setDrop(mark); },
    onDrop: (e: DragEvent) => {
      const d = dragging.current;
      if (d?.kind !== kind) return;
      e.preventDefault(); e.stopPropagation(); end();
      if (d.id === beforeId) return;
      const list: { id: string }[] = kind === "department" ? map.departments : map.departments.find((x) => x.id === to)?.systems ?? [];
      const rest = list.filter((c) => c.id !== d.id);
      const at = beforeId ? rest.findIndex((c) => c.id === beforeId) : -1;
      edit({ op: "move", id: d.id, to, index: at < 0 ? rest.length : at });
    },
  });

  return (
    <div className="bm dense" onDragEnd={end}>
      <div className="bm-top">
      <div className="bm-company" {...flags("company")} onClick={click("company")}>
        <button type="button">{map.company.name}</button>
        {map.company.purpose && <p>{map.company.purpose}</p>}
      </div>
      <button type="button" className="bm-add bm-new-dept" data-node="" onClick={() => onAdd("company", "d")}><Plus /> Department</button>
      </div>
      {map.departments.length > 0 && <div className="bm-trunk" />}
      <div className="bm-cols">
          {map.departments.map((d, i) => (
            <div key={d.id} className="bm-col" style={{ "--h": HUES[i % HUES.length] } as React.CSSProperties}
              data-drop-col={drop === `col:${d.id}` ? "" : undefined} {...target("department", `col:${d.id}`, "company", d.id)}>
              <DeptCard d={d} flags={flags(d.id, d.systems.flatMap((s) => [s.id, ...s.procedures.map((p) => p.id)]))} onClick={click(d.id)} grab={grab(d.id, "department")} />
              {d.systems.map((s) => (
                <div key={s.id} className="bm-card bm-sys" {...flags(s.id, s.procedures.map((p) => p.id))} data-drop={drop === s.id ? "" : undefined}
                  onClick={click(s.id)} {...target("system", s.id, d.id, s.id)}>
                  <Grip onDragStart={grab(s.id, "system")} name={s.name} />
                  <SystemInside s={s} flags={flags} click={click} />
                </div>
              ))}
              <button type="button" className="bm-add" data-node="" data-drop={drop === `end:${d.id}` ? "" : undefined} onClick={() => onAdd(d.id, "s")} {...target("system", `end:${d.id}`, d.id)}><Plus /> System</button>
            </div>
          ))}
      </div>
    </div>
  );
});

function Grip({ onDragStart, name }: { onDragStart: (e: DragEvent) => void; name: string }) {
  return <span className="bm-grip" draggable data-no-pan="" onDragStart={onDragStart} title={`Drag to move ${name}`} aria-hidden><GripVertical /></span>;
}

function DeptCard({ d, flags, onClick, grab }: { d: Department; flags: object; onClick: (e: React.MouseEvent) => void; grab: (e: DragEvent) => void }) {
  return (
    <div className="bm-card bm-dept" {...flags} onClick={onClick}>
      <Grip onDragStart={grab} name={d.name} />
      <button type="button" className="bm-name">{d.name}</button>
      {d.strategy.length ? <div className="bm-strategy">{d.strategy.map((s, i) => <p key={i}>{s}</p>)}</div> : <p className="bm-quiet">No strategy written yet</p>}
    </div>
  );
}

function SystemInside({ s, flags, click }: { s: System; flags: (id: string) => object; click: (id: string) => (e: React.MouseEvent) => void }) {
  return (
    <>
      <button type="button" className="bm-name">{s.name}</button>
      {s.tools.length > 0 && (
        <div className="bm-tools">
          {s.tools.map((t) => <span key={t} className="bm-tool" style={{ "--t": hueOf(t) } as React.CSSProperties}><i aria-hidden>{t[0].toUpperCase()}</i>{t}</span>)}
        </div>
      )}
      {s.procedures.map((p) => (
        <div key={p.id} className="bm-proc" {...flags(p.id)} data-dim={undefined} onClick={click(p.id)}>
          <button type="button" className="bm-name">{p.name}</button>
          {p.steps.length > 0 && <ol>{p.steps.map((t, i) => <li key={i}>{t}</li>)}</ol>}
        </div>
      ))}
      {!s.procedures.length && <p className="bm-quiet">No procedure written yet</p>}
    </>
  );
}

function SidePanel({ map, found, isNew, edit, onPick, onAdd, onFocus }: {
  map: BusinessMap; found: Found | null; isNew: boolean; edit: (...ops: BusinessOp[]) => boolean;
  onPick: (id: string | null) => void; onAdd: (parent: string, what: "d" | "s" | "p") => void; onFocus: () => void;
}) {
  const id = found?.card.id ?? "company";
  const set = (fields: Omit<Extract<BusinessOp, { op: "update" }>, "op" | "id">) => edit({ op: "update", id, ...fields });
  const trail = !found ? "Company" : found.kind === "department" ? "Department" : found.kind === "system" ? `${found.department.name} › System` : `${found.department.name} › ${found.system.name}`;
  const up = !found || found.kind === "department" ? null : found.kind === "system" ? found.department.id : found.system.id;
  const sideways = found?.kind === "department";

  return (
    <aside className="map-side dense" aria-label={`Edit ${found?.card.name ?? "company"}`} onKeyDown={(e) => { if (e.key === "Escape") onPick(null); }}>
      <header>
        {up && <button type="button" className="map-icon" onClick={() => onPick(up)} aria-label="Back to the card it's in"><ArrowLeft /></button>}
        <span title={trail}>{trail}</span>
        <button type="button" className="map-icon" onClick={onFocus} aria-label="Show it on the map" title="Show it on the map"><Crosshair /></button>
        <button type="button" className="map-icon" onClick={() => onPick(null)} aria-label="Close"><X /></button>
      </header>
      <div className="map-side-body">
        <Field label="Name" value={found?.card.name ?? map.company.name} required autoFocus={isNew} onSave={(name) => set({ name })} />
        {!found && <Field label="Purpose" value={map.company.purpose} multiline onSave={(purpose) => set({ purpose })} />}
        {found?.kind === "department" && <>
          <Field label="Strategy" hint="one point per line" value={found.card.strategy.join("\n")} multiline onSave={(strategy) => set({ strategy })} />
          <Inside title="Systems" items={found.card.systems} add="Add a system" onAdd={() => onAdd(id, "s")} onPick={onPick} />
        </>}
        {found?.kind === "system" && <>
          <Field label="Tools" hint="separate with commas" value={found.card.tools.join(", ")} onSave={(tools) => set({ tools })} />
          <Inside title="Procedures" items={found.card.procedures} add="Add a procedure" onAdd={() => onAdd(id, "p")} onPick={onPick} />
        </>}
        {found?.kind === "procedure" && <Field label="Steps" hint="one per line" value={found.card.steps.join("\n")} multiline onSave={(steps) => set({ steps })} />}
        {!found && <Inside title="Departments" items={map.departments} add="Add a department" onAdd={() => onAdd("company", "d")} onPick={onPick} />}

        {found && found.kind !== "department" && (
          <label className="map-field">
            <span>{found.kind === "system" ? "Department" : "System"}</span>
            <select value={up!} onChange={(e) => edit({ op: "move", id, to: e.target.value })}>
              {found.kind === "system"
                ? map.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)
                : map.departments.filter((d) => d.systems.length).map((d) => <optgroup key={d.id} label={d.name}>{d.systems.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>)}
            </select>
          </label>
        )}
        {found && (
          <div className="map-actions">
            <button type="button" className="map-btn" disabled={found.index === 0} onClick={() => edit({ op: "move", id, index: found.index - 1 })}>{sideways ? <ArrowLeft /> : <ArrowUp />}{sideways ? "Left" : "Up"}</button>
            <button type="button" className="map-btn" disabled={found.index === found.list.length - 1} onClick={() => edit({ op: "move", id, index: found.index + 1 })}>{sideways ? <ArrowRight /> : <ArrowDown />}{sideways ? "Right" : "Down"}</button>
            <button type="button" className="map-btn map-danger" title="Undo brings it back" onClick={() => { if (edit({ op: "delete", id })) onPick(up); }}><Trash2 />Delete</button>
          </div>
        )}
      </div>
    </aside>
  );
}

function Inside({ title, items, add, onAdd, onPick }: { title: string; items: { id: string; name: string }[]; add: string; onAdd: () => void; onPick: (id: string) => void }) {
  return (
    <div className="map-field">
      <span>{title}</span>
      <div className="map-list">
        {items.map((x) => <button key={x.id} type="button" onClick={() => onPick(x.id)}>{x.name}</button>)}
        <button type="button" className="map-add" onClick={onAdd}>+ {add}</button>
      </div>
    </div>
  );
}
