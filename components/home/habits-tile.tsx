"use client";

import Link from "next/link";
import { Check, Flame } from "lucide-react";
import { Card } from "@/components/ui/card";
import { useHabits } from "@/components/habits/habits-view";

/** Today's habits at a glance on the Today page: what's closed, what's open, the longest run. */
export function HabitsTile({ token }: { token: string }) {
  const { data, post, busy } = useHabits(token);
  const live = (data?.habits ?? []).filter((h) => !h.archived && h.today.due && !["off", "before"].includes(h.today.status));
  const closed = live.filter((h) => ["done", "rest"].includes(h.today.status)).length;
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between">
        <p className="label-uppercase flex items-center gap-1.5"><Flame className="h-3.5 w-3.5" /> Habits</p>
        <Link href="/habits" className="text-xs text-[hsl(var(--accent-base))] hover:underline">Open</Link>
      </div>
      {!data ? <p className="text-sm text-[hsl(var(--fg-dim))]">Loading…</p> : live.length === 0 ? (
        <p className="text-sm text-[hsl(var(--fg-dim))]">{data.habits.length ? "Nothing due today." : "No habits yet. Add one on the Habits page."}</p>
      ) : (
        <>
          <p className="mb-3 text-sm">{closed} of {live.length} closed today{data.perfect_today ? ". Perfect day." : "."}</p>
          <ul className="dense space-y-1.5">
            {live.slice(0, 6).map((h) => {
              const done = h.today.status === "done";
              const quick = h.unit === "check" && h.kind === "build";
              return (
                <li key={h.id} className="flex items-center gap-2 text-sm">
                  <button disabled={!quick || busy} onClick={() => post({ action: "log", id: h.id, op: done ? "undo" : "done" })}
                    title={quick ? (done ? "Undo" : "Mark done") : "Log it on the Habits page"}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border" style={{ borderColor: h.color, background: done ? h.color : "transparent" }}>
                    {done && <Check className="h-3 w-3 text-black" />}
                  </button>
                  <span className={done ? "truncate opacity-60" : "truncate"}>{h.name}</span>
                  {h.streaks && h.stats.streak > 0 && <span className="ml-auto font-mono text-[11px] text-[hsl(var(--fg-dim))]">{h.stats.streak}{h.stats.unit[0]}</span>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}
