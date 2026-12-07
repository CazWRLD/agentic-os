"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive, Award, Check, ChevronLeft, Flame, Loader2, Minus, Moon, Palmtree, Pause, Pencil, Play, Plus,
  RotateCcw, Sun, Sunrise, Sunset, Trash2, X,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

/* ---------- types (mirror scripts/habits.py view()) ---------- */
type Status = "done" | "partial" | "missed" | "rest" | "vacation" | "off" | "open" | "unlogged" | "before";
type Schedule = { type: "daily" | "weekdays" | "per_week" | "per_month" | "every"; days: number[]; n: number };
type Rule = { cue: string; reward: string; routine: string };
export type Habit = {
  id: string; name: string; kind: "build" | "quit"; unit: "check" | "count" | "minutes" | "checklist";
  goal: number; limit: number; steps: string[]; schedule: Schedule; time: "morning" | "afternoon" | "evening" | "anytime";
  group: string; color: string; reminders: string[]; streaks: boolean; keystone: boolean; archived: boolean; rule: Rule; start: string;
  today: { status: Status; v: number | null; steps: number[]; due: boolean };
  stats: {
    streak: number; best: number; unit: string; total: number; rate30: number | null; rate: number | null; avg: number | null;
    weak_day: { day: string; rate: number } | null; whys: { d: string; why: string }[]; heat: { d: string; s: Status; v: number | null }[];
    period?: { done: number; need: number };
  };
};
export type HabitsView = {
  ok: boolean; error?: string; reply?: string; date: string; habits: Habit[]; on_vacation: boolean;
  vacations: { from: string; to: string | null }[]; awards: { key: string; label: string; date: string }[];
  settings: { rest_per_week: number }; brief: string; evening: string; perfect_today: boolean;
};

const PALETTE = ["#4ade80", "#38bdf8", "#f472b6", "#facc15", "#a78bfa", "#fb923c", "#2dd4bf", "#f87171", "#94a3b8", "#c084fc"];
const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const TIMES = [
  { key: "morning", label: "Morning", icon: Sunrise },
  { key: "afternoon", label: "Afternoon", icon: Sun },
  { key: "evening", label: "Evening", icon: Sunset },
  { key: "anytime", label: "Anytime", icon: Moon },
] as const;
const MILESTONES = [3, 7, 14, 21, 30, 50, 66, 100, 150, 200, 365, 500, 1000];
const dim = "text-[hsl(var(--fg-dim))]";
const btn = "inline-flex items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-2.5 py-1 text-xs hover:bg-[hsl(var(--bg-elevated))] disabled:opacity-40";
const input = "w-full rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] px-2.5 py-1.5 text-sm outline-none focus:border-[hsl(var(--accent-base))]";

export function useHabits(token: string) {
  const [data, setData] = useState<HabitsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);
  const headers = useMemo(() => ({ authorization: `Bearer ${token}`, "content-type": "application/json" }), [token]);
  const load = useCallback(async () => {
    const r = await fetch("/api/habits", { headers }).then((r) => r.json()).catch(() => null);
    if (r?.habits) setData(r);
    else setNote({ text: r?.error ?? "Couldn't load habits.", err: true });
  }, [headers]);
  const post = useCallback(async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch("/api/habits", { method: "POST", headers, body: JSON.stringify(body) }).then((r) => r.json());
      if (r?.habits) setData(r);
      setNote(r?.ok ? (r.reply ? { text: r.reply } : null) : { text: r?.error ?? "That didn't work.", err: true });
      return !!r?.ok;
    } catch (e) {
      setNote({ text: (e as Error).message, err: true });
      return false;
    } finally {
      setBusy(false);
    }
  }, [headers]);
  useEffect(() => { load(); }, [load]);
  return { data, busy, note, setNote, post, load };
}

/* ---------- small pieces ---------- */
function statusColor(s: Status, color: string): string | undefined {
  if (s === "done") return color;
  if (s === "partial") return color + "66";
  if (s === "missed" || s === "unlogged") return "hsl(var(--status-err) / 0.55)";
  if (s === "rest" || s === "vacation") return "hsl(var(--fg-dim) / 0.45)";
  return undefined;
}

function Ring({ pct, color, size = 34, children }: { pct: number; color: string; size?: number; children?: React.ReactNode }) {
  const r = size / 2 - 3, c = 2 * Math.PI * r;
  return (
    <span className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="hsl(var(--border-default))" strokeWidth={3} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, Math.max(0, pct)))} className="transition-all duration-300" />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center">{children}</span>
    </span>
  );
}

function WeekStrip({ h }: { h: Habit }) {
  const days = h.stats.heat.slice(-7);
  return (
    <div className="flex gap-1" title="Last 7 days">
      {days.map((x) => (
        <span key={x.d} title={`${x.d}: ${x.s}`} className="h-2.5 w-2.5 rounded-sm border border-[hsl(var(--border-subtle))]"
          style={{ background: statusColor(x.s, h.color) }} />
      ))}
    </div>
  );
}

function Heatmap({ h }: { h: Habit }) {
  // columns are weeks (Mon..Sun), oldest left
  const cells = h.stats.heat;
  const first = new Date(cells[0].d + "T00:00:00");
  const pad = (first.getDay() + 6) % 7;
  const grid: ({ d: string; s: Status } | null)[] = [...Array(pad).fill(null), ...cells];
  const weeks: (typeof grid)[] = [];
  for (let i = 0; i < grid.length; i += 7) weeks.push(grid.slice(i, i + 7));
  return (
    <div className="flex gap-[3px] overflow-x-auto pb-1">
      {weeks.map((w, i) => (
        <div key={i} className="flex flex-col gap-[3px]">
          {w.map((x, j) => (
            <span key={j} title={x ? `${x.d}: ${x.s}` : ""} className="h-2.5 w-2.5 rounded-[2px]"
              style={{ background: x ? statusColor(x.s, h.color) ?? "hsl(var(--bg-inset))" : "transparent", opacity: x?.s === "before" ? 0.25 : 1 }} />
          ))}
        </div>
      ))}
    </div>
  );
}

function scheduleText(s: Schedule): string {
  if (s.type === "daily") return "Every day";
  if (s.type === "weekdays") return s.days.map((d) => WD[d]).join(" ");
  if (s.type === "per_week") return `${s.n}× a week`;
  if (s.type === "per_month") return `${s.n}× a month`;
  return `Every ${s.n} days`;
}

/* ---------- timers survive page changes ---------- */
const TIMER_KEY = "dh-habit-timers";
function readTimers(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(TIMER_KEY) || "{}"); } catch { return {}; }
}
function writeTimers(t: Record<string, number>) {
  try { localStorage.setItem(TIMER_KEY, JSON.stringify(t)); } catch { /* private mode */ }
}

/* ---------- one habit row on the Today tab ---------- */
function HabitRow({ h, date, post, busy, timers, setTimers }: {
  h: Habit; date: string | null; post: (b: Record<string, unknown>) => Promise<boolean>; busy: boolean;
  timers: Record<string, number>; setTimers: (t: Record<string, number>) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [why, setWhy] = useState("");
  const [now, setNow] = useState(Date.now());
  const running = timers[h.id];
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const viewDay = date ? h.stats.heat.find((x) => x.d === date) : null;
  const st: Status = date ? viewDay?.s ?? "open" : h.today.status;
  const v = (date ? viewDay?.v : h.today.v) ?? 0;
  const log = (op: string, extra: Record<string, unknown> = {}) => post({ action: "log", id: h.id, op, ...(date ? { date } : {}), ...extra });
  const goal = h.unit === "checklist" ? h.steps.length : h.unit === "check" ? 1 : h.goal;
  const quit = h.kind === "quit";
  const done = st === "done";
  const pct = quit ? (h.limit ? Math.min(1, v / h.limit) : 0) : Math.min(1, v / (goal || 1));

  const stopTimer = async () => {
    const mins = Math.max(1, Math.round((Date.now() - running) / 60000));
    const t = { ...timers };
    delete t[h.id];
    setTimers(t);
    await log(quit ? "slip" : "inc", { value: mins });
  };

  let control: React.ReactNode;
  if (st === "rest" || st === "missed" || st === "vacation") {
    control = <button className={btn} disabled={busy} onClick={() => log("undo")}><RotateCcw className="h-3.5 w-3.5" /> Undo</button>;
  } else if (quit) {
    control = (
      <div className="flex items-center gap-1.5">
        {h.unit !== "check" && (
          <button className={btn} disabled={busy} onClick={() => log("slip", { value: h.unit === "minutes" ? 5 : 1 })} title="Log a slip">
            <Plus className="h-3.5 w-3.5" /> {h.unit === "minutes" ? "5 min" : "1"}
          </button>
        )}
        <button disabled={busy} onClick={() => log(done ? "undo" : "done")}
          className={cn(btn, done && "border-transparent text-black")} style={done ? { background: h.color } : undefined}>
          <Check className="h-3.5 w-3.5" /> {done ? "Clean" : "Stayed clean"}
        </button>
      </div>
    );
  } else if (h.unit === "check") {
    control = (
      <button disabled={busy} onClick={() => log(done ? "undo" : "done")} aria-label={done ? "Undo" : "Done"}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 transition-colors"
        style={{ borderColor: h.color, background: done ? h.color : "transparent" }}>
        {done && <Check className="h-5 w-5 text-black" />}
      </button>
    );
  } else if (h.unit === "count") {
    control = (
      <div className="flex items-center gap-1.5">
        <button className={btn} disabled={busy || !v} onClick={() => log("inc", { value: -1 })} aria-label="Less"><Minus className="h-3.5 w-3.5" /></button>
        <Ring pct={pct} color={h.color}><span className="font-mono text-[10px]">{v}</span></Ring>
        <button className={btn} disabled={busy} onClick={() => log("inc", { value: 1 })} aria-label="More"><Plus className="h-3.5 w-3.5" /></button>
      </div>
    );
  } else if (h.unit === "minutes") {
    const live = running ? Math.floor((now - running) / 1000) : 0;
    control = (
      <div className="flex items-center gap-1.5">
        {running
          ? <button className={btn} onClick={stopTimer}><Pause className="h-3.5 w-3.5" /> {Math.floor(live / 60)}:{String(live % 60).padStart(2, "0")}</button>
          : <button className={btn} disabled={busy || !!date} title={date ? "Timer only runs for today" : "Start a timer"}
              onClick={() => setTimers({ ...timers, [h.id]: Date.now() })}><Play className="h-3.5 w-3.5" /> Timer</button>}
        <button className={btn} disabled={busy} onClick={() => log("inc", { value: 5 })}>+5</button>
        <Ring pct={pct} color={h.color}><span className="font-mono text-[10px]">{v}</span></Ring>
      </div>
    );
  } else {
    const ticked = date ? [] : h.today.steps;
    control = (
      <div className="flex flex-wrap justify-end gap-1">
        {h.steps.map((s, i) => (
          <button key={i} disabled={busy || !!date} onClick={() => log("step", { step: i })}
            className={cn("rounded-full border px-2 py-0.5 text-[11px]", ticked.includes(i) ? "border-transparent text-black" : "border-[hsl(var(--border-default))]")}
            style={ticked.includes(i) ? { background: h.color } : undefined}>{s}</button>
        ))}
        {date && <button className={btn} disabled={busy} onClick={() => log(done ? "undo" : "done")}>{done ? "Undo" : "All done"}</button>}
      </div>
    );
  }

  const unitLabel = quit
    ? h.unit === "check" ? "stay off it" : `${v ? `${v} of ` : "limit "}${h.limit}${h.unit === "minutes" ? " min" : ""}`
    : h.unit === "count" ? `${v} of ${h.goal}` : h.unit === "minutes" ? `${v} of ${h.goal} min` : h.unit === "checklist" ? `${h.steps.length} steps` : "";
  const next = MILESTONES.find((m) => m > h.stats.streak);

  return (
    <div className="group relative flex items-center gap-3 rounded-md border border-[hsl(var(--border-subtle))] bg-[hsl(var(--bg-surface))] px-3 py-2.5"
      style={{ borderLeft: `3px solid ${h.color}` }}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("truncate text-sm font-medium", done && "opacity-70")}>{h.name}</span>
          {h.keystone && <span className="rounded-full bg-[hsl(var(--accent-dim))] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[hsl(var(--accent-base))]">Hard thing</span>}
          {h.group && <span className={cn("text-[11px]", dim)}>{h.group}</span>}
          {st === "missed" && <span className="text-[11px] text-[hsl(var(--status-err))]">missed</span>}
          {st === "rest" && <span className={cn("text-[11px]", dim)}>rest day</span>}
        </div>
        <div className={cn("mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]", dim)}>
          {h.streaks && (
            <span className="flex items-center gap-1" title={`Best ${h.stats.best} ${h.stats.unit}${next ? `, next milestone ${next}` : ""}`}>
              <Flame className="h-3 w-3" style={{ color: h.stats.streak ? h.color : undefined }} /> {h.stats.streak} {h.stats.unit}
            </span>
          )}
          {h.stats.period && <span>{h.stats.period.done} of {h.stats.period.need} this {h.schedule.type === "per_week" ? "week" : "month"}</span>}
          {unitLabel && <span>{unitLabel}</span>}
          <WeekStrip h={h} />
        </div>
        {quit && (h.rule.cue || h.rule.routine) && (
          <p className={cn("mt-1 text-[11px]", dim)}>
            {h.rule.cue && <>When <span className="text-[hsl(var(--fg-secondary))]">{h.rule.cue}</span>, </>}
            {h.rule.routine && <>do <span className="text-[hsl(var(--fg-secondary))]">{h.rule.routine}</span></>}
            {h.rule.reward && <> for <span className="text-[hsl(var(--fg-secondary))]">{h.rule.reward}</span></>}.
          </p>
        )}
      </div>
      {control}
      <button className={cn(btn, "px-1.5")} onClick={() => setMenu((m) => !m)} aria-label="More">⋯</button>
      {menu && (
        <div className="absolute right-2 top-full z-20 mt-1 w-64 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] p-2 shadow-lg">
          <input className={input} placeholder="Why did it slip? (optional)" value={why} onChange={(e) => setWhy(e.target.value)} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button className={btn} disabled={busy} onClick={async () => { if (await log("miss", { why })) { setMenu(false); setWhy(""); } }}><X className="h-3.5 w-3.5" /> Missed</button>
            <button className={btn} disabled={busy} onClick={async () => { if (await log("rest")) setMenu(false); }}>Rest day</button>
            <button className={btn} disabled={busy} onClick={async () => { if (await log("undo")) setMenu(false); }}><RotateCcw className="h-3.5 w-3.5" /> Clear</button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- editor ---------- */
type Draft = Omit<Habit, "id" | "today" | "stats" | "archived"> & { id?: string };
const blank = (): Draft => ({
  name: "", kind: "build", unit: "check", goal: 1, limit: 0, steps: [], schedule: { type: "daily", days: [], n: 1 },
  time: "anytime", group: "", color: PALETTE[Math.floor(Math.random() * PALETTE.length)], reminders: [], streaks: true,
  keystone: false, rule: { cue: "", reward: "", routine: "" }, start: new Date().toLocaleDateString("en-CA"),
});

function Editor({ initial, groups, onSave, onCancel, busy, error }: {
  initial: Draft; groups: string[]; busy: boolean; onSave: (d: Draft) => void; onCancel: () => void; error?: string;
}) {
  const [d, setD] = useState<Draft>(initial);
  const [steps, setSteps] = useState(initial.steps.join(", "));
  const [rem, setRem] = useState(initial.reminders.join(", "));
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const sc = d.schedule;
  const label = (t: string, c: React.ReactNode) => <label className="block"><span className={cn("mb-1 block text-[11px] uppercase tracking-wide", dim)}>{t}</span>{c}</label>;
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2">
        <button className={btn} onClick={onCancel}><ChevronLeft className="h-3.5 w-3.5" /> Back</button>
        <h2 className="text-sm font-semibold">{initial.id ? `Edit ${initial.name}` : "New habit"}</h2>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {label("Name", <input className={input} value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="Read 20 pages" autoFocus />)}
        {label("Build or break", (
          <div className="flex gap-1.5">
            {(["build", "quit"] as const).map((k) => (
              <button key={k} className={cn(btn, d.kind === k && "border-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]")} onClick={() => set("kind", k)}>
                {k === "build" ? "Build it" : "Break it"}
              </button>
            ))}
          </div>
        ))}
        {label("Track it as", (
          <div className="flex flex-wrap gap-1.5">
            {(["check", "count", "minutes", "checklist"] as const).map((u) => (
              <button key={u} className={cn(btn, d.unit === u && "border-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]")} onClick={() => set("unit", u)}>
                {{ check: "Yes / no", count: "Count", minutes: "Minutes", checklist: "Checklist" }[u]}
              </button>
            ))}
          </div>
        ))}
        {d.unit === "checklist"
          ? label("Steps (comma separated)", <input className={input} value={steps} onChange={(e) => setSteps(e.target.value)} placeholder="stretch, make bed, journal" />)
          : d.kind === "quit"
            ? d.unit !== "check" && label(d.unit === "minutes" ? "Allowed minutes a day (0 = none)" : "Allowed a day (0 = none)",
                <input type="number" min={0} className={input} value={d.limit} onChange={(e) => set("limit", Number(e.target.value))} />)
            : d.unit !== "check" && label(d.unit === "minutes" ? "Daily goal (minutes)" : "Daily goal",
                <input type="number" min={1} className={input} value={d.goal} onChange={(e) => set("goal", Number(e.target.value))} />)}
        {label("How often", (
          <div className="space-y-2">
            <select className={input} value={sc.type} onChange={(e) => set("schedule", { ...sc, type: e.target.value as Schedule["type"], n: sc.n || 1 })}>
              <option value="daily">Every day</option>
              <option value="weekdays">On certain days</option>
              <option value="per_week">A number of times a week</option>
              <option value="per_month">A number of times a month</option>
              <option value="every">Every few days</option>
            </select>
            {sc.type === "weekdays" && (
              <div className="flex flex-wrap gap-1">
                {WD.map((w, i) => (
                  <button key={w} className={cn(btn, sc.days.includes(i) && "border-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]")}
                    onClick={() => setD((x) => ({ ...x, schedule: { ...x.schedule, days: x.schedule.days.includes(i) ? x.schedule.days.filter((y) => y !== i) : [...x.schedule.days, i].sort() } }))}>{w}</button>
                ))}
              </div>
            )}
            {["per_week", "per_month", "every"].includes(sc.type) && (
              <input type="number" min={1} className={input} value={sc.n} onChange={(e) => set("schedule", { ...sc, n: Number(e.target.value) })} />
            )}
          </div>
        ))}
        {label("Time of day", (
          <div className="flex flex-wrap gap-1.5">
            {TIMES.map((t) => (
              <button key={t.key} className={cn(btn, d.time === t.key && "border-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]")} onClick={() => set("time", t.key)}>
                <t.icon className="h-3.5 w-3.5" /> {t.label}
              </button>
            ))}
          </div>
        ))}
        {label("Group", (
          <>
            <input className={input} list="habit-groups" value={d.group} onChange={(e) => set("group", e.target.value)} placeholder="health, work…" />
            <datalist id="habit-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </>
        ))}
        {label("Reminders (HH:MM, comma separated)", <input className={input} value={rem} onChange={(e) => setRem(e.target.value)} placeholder="07:30, 21:00" />)}
        {label("Colour", (
          <div className="flex flex-wrap gap-1.5">
            {PALETTE.map((c) => (
              <button key={c} onClick={() => set("color", c)} aria-label={c} className={cn("h-6 w-6 rounded-full border-2", d.color === c ? "border-[hsl(var(--fg-primary))]" : "border-transparent")} style={{ background: c }} />
            ))}
          </div>
        ))}
        {label("Started", <input type="date" className={input} value={d.start} onChange={(e) => set("start", e.target.value)} />)}
        <div className="flex flex-col gap-2 pt-5 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={d.keystone} onChange={(e) => set("keystone", e.target.checked)} /> This is my hard thing (the brief leads with it)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={d.streaks} onChange={(e) => set("streaks", e.target.checked)} /> Track a streak</label>
        </div>
        {d.kind === "quit" && (
          <div className="md:col-span-2">
            <p className={cn("mb-2 text-[11px] uppercase tracking-wide", dim)}>Swap the routine: keep the cue and the reward, change what you do</p>
            <div className="grid gap-2 md:grid-cols-3">
              <input className={input} value={d.rule.cue} onChange={(e) => set("rule", { ...d.rule, cue: e.target.value })} placeholder="Cue: bored in bed" />
              <input className={input} value={d.rule.reward} onChange={(e) => set("rule", { ...d.rule, reward: e.target.value })} placeholder="Reward: switching off" />
              <input className={input} value={d.rule.routine} onChange={(e) => set("rule", { ...d.rule, routine: e.target.value })} placeholder="New routine: read five pages" />
            </div>
          </div>
        )}
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        {error && <p className="mr-auto text-sm text-[hsl(var(--status-err))]">{error}</p>}
        <button className={btn} onClick={onCancel}>Cancel</button>
        <button className={cn(btn, "border-transparent bg-[hsl(var(--accent-base))] text-white")} disabled={busy || !d.name.trim()}
          onClick={() => onSave({ ...d, steps: steps.split(",").map((x) => x.trim()).filter(Boolean), reminders: rem.split(",").map((x) => x.trim()).filter(Boolean) })}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
        </button>
      </div>
    </Card>
  );
}

/* ---------- the page ---------- */
type Tab = "today" | "stats" | "awards" | "manage";

export function HabitsView({ token, agent }: { token: string; agent: string }) {
  const { data, busy, note, setNote, post } = useHabits(token);
  const [tab, setTab] = useState<Tab>("today");
  const [yesterday, setYesterday] = useState(false);
  const [group, setGroup] = useState<string>("");
  const [editing, setEditing] = useState<Draft | null>(null);
  const [vac, setVac] = useState<{ from: string; to: string } | null>(null);
  const [timers, setTimersState] = useState<Record<string, number>>({});
  useEffect(() => setTimersState(readTimers()), []);
  const setTimers = (t: Record<string, number>) => { setTimersState(t); writeTimers(t); };

  useEffect(() => {
    if (!note || note.err) return;
    const t = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(t);
  }, [note, setNote]);

  if (!data) return <div className={cn("flex items-center gap-2 text-sm", dim)}><Loader2 className="h-4 w-4 animate-spin" /> Loading habits…</div>;

  const live = data.habits.filter((h) => !h.archived);
  const topAwards = (() => {
    const best = new Map<string, { n: number; a: HabitsView["awards"][number] }>();
    const rest: HabitsView["awards"] = [];
    for (const a of data.awards) {
      const [kind, hid, n] = a.key.split(":");
      if ((kind === "streak" || kind === "total") && n) {
        const k = `${kind}:${hid}`;
        if (!best.has(k) || Number(n) > best.get(k)!.n) best.set(k, { n: Number(n), a });
      } else rest.push(a);
    }
    return [...rest, ...Array.from(best.values()).map((x) => x.a)].sort((a, b) => b.date.localeCompare(a.date));
  })();
  const groups = Array.from(new Set(live.map((h) => h.group).filter(Boolean)));
  const ydate = new Date(new Date(data.date + "T00:00:00").getTime() - 86400000).toLocaleDateString("en-CA");
  const dayOf = (h: Habit) => (yesterday ? h.stats.heat.find((x) => x.d === ydate)?.s : h.today.status);
  const shown = live.filter((h) => !group || h.group === group);
  const onToday = shown.filter((h) => dayOf(h) !== "off" && dayOf(h) !== "before");
  const offToday = shown.filter((h) => dayOf(h) === "off");
  const closed = onToday.filter((h) => ["done", "rest"].includes(dayOf(h) ?? "")).length;

  const save = async (d: Draft) => {
    const { id, ...rest } = d as Draft & Partial<Pick<Habit, "today" | "stats" | "archived">>;
    const { today: _t, stats: _s, archived: _a, ...habit } = rest; // eslint-disable-line @typescript-eslint/no-unused-vars
    const ok = await post(id ? { action: "edit", id, habit } : { action: "add", habit });
    if (ok) setEditing(null);
  };

  if (editing) return <Editor initial={editing} groups={groups} busy={busy} onSave={save} onCancel={() => { setEditing(null); setNote(null); }} error={note?.err ? note.text : undefined} />;

  return (
    <div className="space-y-4">
      {/* what Celeste would say */}
      <Card className="p-4">
        <p className={cn("label-uppercase mb-1.5")}>{agent} in the brief</p>
        <p className="text-sm leading-relaxed">{data.brief || "Nothing to say yet."}</p>
        <p className={cn("mt-2 text-xs", dim)}>Tonight: {data.evening}</p>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-[hsl(var(--border-default))] p-0.5">
          {(["today", "stats", "awards", "manage"] as Tab[]).map((t) => (
            <button key={t} onClick={() => setTab(t)} data-tab={t}
              className={cn("rounded px-3 py-1 text-xs", tab === t ? "bg-[hsl(var(--bg-elevated))] font-medium" : dim)}>{t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </div>
        {groups.length > 0 && tab !== "awards" && (
          <div className="flex flex-wrap gap-1">
            {["", ...groups].map((g) => (
              <button key={g || "all"} onClick={() => setGroup(g)} className={cn(btn, group === g && "border-[hsl(var(--accent-base))] text-[hsl(var(--accent-base))]")}>{g || "All"}</button>
            ))}
          </div>
        )}
        <div className="ml-auto flex gap-2">
          <button className={btn} onClick={() => setVac(vac ? null : { from: data.date, to: "" })}><Palmtree className="h-3.5 w-3.5" /> {data.on_vacation ? "On vacation" : "Vacation"}</button>
          <button className={cn(btn, "border-transparent bg-[hsl(var(--accent-base))] text-white")} onClick={() => setEditing(blank())}><Plus className="h-3.5 w-3.5" /> New habit</button>
        </div>
      </div>

      {note && (
        <div className={cn("rounded-md border px-3 py-2 text-sm", note.err ? "border-[hsl(var(--status-err))] text-[hsl(var(--status-err))]" : "border-[hsl(var(--border-default))]")}>
          {note.text}
        </div>
      )}

      {vac && (
        <Card className="flex flex-wrap items-end gap-3 p-4">
          {data.on_vacation ? (
            <>
              <p className="text-sm">You&apos;re on vacation; streaks are frozen.</p>
              <button className={btn} disabled={busy} onClick={async () => { if (await post({ action: "vacation", off: true })) setVac(null); }}>I&apos;m back</button>
            </>
          ) : (
            <>
              <label className="text-xs">From<input type="date" className={input} value={vac.from} onChange={(e) => setVac({ ...vac, from: e.target.value })} /></label>
              <label className="text-xs">To (blank = until I&apos;m back)<input type="date" className={input} value={vac.to} onChange={(e) => setVac({ ...vac, to: e.target.value })} /></label>
              <button className={btn} disabled={busy} onClick={async () => { if (await post({ action: "vacation", from: vac.from, to: vac.to || null })) setVac(null); }}>Freeze streaks</button>
            </>
          )}
          <p className={cn("w-full text-xs", dim)}>Vacation pauses every habit: nothing is due and no streak breaks. Rest days are per habit, {data.settings.rest_per_week} a week.</p>
        </Card>
      )}

      {tab === "today" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex rounded-md border border-[hsl(var(--border-default))] p-0.5">
              {[false, true].map((y) => (
                <button key={String(y)} onClick={() => setYesterday(y)} className={cn("rounded px-3 py-1 text-xs", yesterday === y ? "bg-[hsl(var(--bg-elevated))] font-medium" : dim)}>
                  {y ? "Yesterday" : "Today"}
                </button>
              ))}
            </div>
            {onToday.length > 0 && (
              <span className={cn("text-xs", dim)}>
                {closed} of {onToday.length} closed{!yesterday && data.perfect_today ? " · perfect day" : ""}
              </span>
            )}
          </div>
          {live.length === 0 && (
            <Card className="p-6 text-sm">
              No habits yet. Add one here, or tell {agent} &ldquo;my hard thing is …&rdquo; and she&apos;ll hold you to it every morning.
            </Card>
          )}
          {TIMES.map((t) => {
            const rows = onToday.filter((h) => h.time === t.key);
            if (!rows.length) return null;
            return (
              <section key={t.key}>
                <p className="label-uppercase mb-2 flex items-center gap-1.5"><t.icon className="h-3.5 w-3.5" /> {t.label}</p>
                <div className="space-y-2">
                  {rows.map((h) => <HabitRow key={h.id} h={h} date={yesterday ? ydate : null} post={post} busy={busy} timers={timers} setTimers={setTimers} />)}
                </div>
              </section>
            );
          })}
          {offToday.length > 0 && (
            <p className={cn("text-xs", dim)}>Not due {yesterday ? "yesterday" : "today"}: {offToday.map((h) => h.name).join(", ")}</p>
          )}
        </div>
      )}

      {tab === "stats" && (
        <div className="grid gap-3 md:grid-cols-2">
          {shown.length === 0 && <p className={cn("text-sm", dim)}>Stats show up once you have a habit.</p>}
          {shown.map((h) => (
            <Card key={h.id} className="p-4" style={{ borderTop: `3px solid ${h.color}` }}>
              <div className="mb-3 flex items-baseline justify-between gap-2">
                <h3 className="truncate text-sm font-semibold">{h.name}</h3>
                <span className={cn("text-[11px]", dim)}>{scheduleText(h.schedule)}</span>
              </div>
              <div className="mb-3 grid grid-cols-4 gap-2 text-center">
                {[
                  ["Streak", `${h.stats.streak}`, h.stats.unit],
                  ["Best", `${h.stats.best}`, h.stats.unit],
                  ["30 days", h.stats.rate30 == null ? "–" : `${h.stats.rate30}%`, "success"],
                  ["Check-ins", `${h.stats.total}`, h.stats.avg != null && h.unit !== "check" ? `avg ${h.stats.avg}` : "total"],
                ].map(([k, v, sub]) => (
                  <div key={k} className="rounded-md bg-[hsl(var(--bg-inset))] px-1 py-2">
                    <p className="font-mono text-lg leading-none">{v}</p>
                    <p className={cn("mt-1 text-[10px] uppercase tracking-wide", dim)}>{k}</p>
                    <p className={cn("text-[10px]", dim)}>{sub}</p>
                  </div>
                ))}
              </div>
              <Heatmap h={h} />
              <div className={cn("mt-2 space-y-1 text-xs", dim)}>
                {h.stats.rate != null && <p>All-time success {h.stats.rate}% (rest days, off days and vacation don&apos;t count against you).</p>}
                {h.stats.weak_day && <p className="text-[hsl(var(--status-warn))]">Weak spot: {h.stats.weak_day.day[0].toUpperCase() + h.stats.weak_day.day.slice(1)}s, {h.stats.weak_day.rate}% lately.</p>}
                {h.stats.whys.length > 0 && <p>Recent misses: {h.stats.whys.map((w) => `${w.d.slice(5)} ${w.why}`).join(" · ")}</p>}
              </div>
            </Card>
          ))}
        </div>
      )}

      {tab === "awards" && (
        <div className="grid gap-3 md:grid-cols-2">
          <Card className="p-4">
            <p className="label-uppercase mb-2 flex items-center gap-1.5"><Award className="h-3.5 w-3.5" /> Earned</p>
            {topAwards.length === 0 ? <p className={cn("text-sm", dim)}>The first one comes with your first check-in.</p> : (
              <ul className="space-y-1.5 text-sm">
                {topAwards.map((a) => (
                  <li key={a.key} className="flex justify-between gap-3"><span>{a.label}</span><span className={cn("font-mono text-[11px]", dim)}>{a.date}</span></li>
                ))}
              </ul>
            )}
          </Card>
          <Card className="p-4">
            <p className="label-uppercase mb-2">Next up</p>
            <ul className="space-y-2 text-sm">
              {live.filter((h) => h.streaks).map((h) => {
                const next = MILESTONES.find((m) => m > h.stats.best) ?? 0;
                const pct = next ? h.stats.streak / next : 1;
                return (
                  <li key={h.id}>
                    <div className="flex justify-between"><span>{next}-{h.stats.unit.replace(/s$/, "")} run on {h.name}</span><span className={dim}>{Math.max(0, next - h.stats.streak)} to go</span></div>
                    <div className="mt-1 h-1.5 rounded-full bg-[hsl(var(--bg-inset))]"><div className="h-1.5 rounded-full" style={{ width: `${Math.min(100, pct * 100)}%`, background: h.color }} /></div>
                  </li>
                );
              })}
            </ul>
          </Card>
        </div>
      )}

      {tab === "manage" && (
        <div className="space-y-2">
          {data.habits.filter((h) => !group || h.group === group).map((h) => (
            <div key={h.id} className={cn("flex items-center gap-3 rounded-md border border-[hsl(var(--border-subtle))] px-3 py-2", h.archived && "opacity-50")}
              style={{ borderLeft: `3px solid ${h.color}` }}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{h.name}{h.keystone && <span className="ml-2 text-[10px] uppercase text-[hsl(var(--accent-base))]">hard thing</span>}{h.archived && <span className={cn("ml-2 text-[10px] uppercase", dim)}>archived</span>}</p>
                <p className={cn("text-[11px]", dim)}>
                  {h.kind === "quit" ? "Break" : "Build"} · {scheduleText(h.schedule)} · {h.time}{h.group ? ` · ${h.group}` : ""}{h.reminders.length ? ` · reminds ${h.reminders.join(", ")}` : ""}
                </p>
              </div>
              <button className={btn} onClick={() => setEditing({ ...h })}><Pencil className="h-3.5 w-3.5" /> Edit</button>
              <button className={btn} disabled={busy} onClick={() => post({ action: h.archived ? "restore" : "archive", id: h.id })}><Archive className="h-3.5 w-3.5" /> {h.archived ? "Restore" : "Archive"}</button>
              <button className={btn} disabled={busy} onClick={() => { if (confirm(`Delete ${h.name} and all its history?`)) post({ action: "delete", id: h.id }); }}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
          <Card className="mt-4 flex flex-wrap items-center gap-3 p-4 text-sm">
            <span>Rest days allowed per habit, per week</span>
            <select className={cn(input, "w-20")} value={data.settings.rest_per_week} onChange={(e) => post({ action: "settings", settings: { rest_per_week: Number(e.target.value) } })}>
              {[0, 1, 2, 3, 7].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <span className={cn("text-xs", dim)}>A rest day holds a streak without adding to it.</span>
          </Card>
        </div>
      )}
    </div>
  );
}
