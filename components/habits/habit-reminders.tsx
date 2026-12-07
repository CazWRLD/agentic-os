"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, X } from "lucide-react";

type Due = { id: string; name: string; time: string; body: string };

/**
 * Habit reminders (the times set on each habit). Once a minute it asks scripts/habits.py which
 * reminders just came due for habits that are still open; each fires once a day. Shows a card in the
 * corner, plus a desktop notification when the window is hidden. Local only.
 */
export function HabitReminders({ token }: { token: string }) {
  const [items, setItems] = useState<Due[]>([]);
  const router = useRouter();
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/habits", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ action: "due" }),
        }).then((r) => r.json());
        const due: Due[] = r?.due ?? [];
        if (stop || !due.length) return;
        setItems((cur) => [...cur, ...due].slice(-3));
        for (const d of due) {
          try {
            if (document.visibilityState !== "visible" && "Notification" in window && Notification.permission === "granted") {
              const n = new Notification(d.name, { body: d.body, tag: `habit-${d.id}-${d.time}` });
              n.onclick = () => { window.focus(); router.push("/habits"); n.close(); };
            }
          } catch { /* notifications not supported */ }
        }
      } catch { /* console restarting; try next minute */ }
    };
    const first = setTimeout(tick, 15_000);
    const t = setInterval(tick, 60_000);
    return () => { stop = true; clearTimeout(first); clearInterval(t); };
  }, [token, router]);

  if (!items.length) return null;
  return (
    <div className="fixed bottom-4 left-4 z-50 flex w-72 flex-col gap-2">
      {items.map((d, i) => (
        <div key={`${d.id}-${d.time}-${i}`} className="flex items-start gap-2 rounded-md border border-[hsl(var(--border-default))] bg-[hsl(var(--bg-elevated))] p-3 shadow-lg">
          <Bell className="mt-0.5 h-4 w-4 shrink-0 text-orange-400" />
          <button className="min-w-0 flex-1 text-left" onClick={() => { router.push("/habits"); setItems((x) => x.filter((_, j) => j !== i)); }}>
            <p className="truncate text-sm font-medium">{d.name}</p>
            <p className="text-xs text-[hsl(var(--fg-dim))]">{d.body}</p>
          </button>
          <button aria-label="Dismiss" onClick={() => setItems((x) => x.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </div>
  );
}
