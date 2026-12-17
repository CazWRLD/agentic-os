"use client";
/**
 * The Spend page's area chart (recharts). Loaded with next/dynamic from spend-view.tsx, so
 * recharts only downloads when the Spend page opens.
 */
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { SpendDay } from "@/lib/spend-calc";
import { compact, money } from "@/lib/spend-calc";
import { useThemeColors } from "@/lib/theme-colors";

const TOKENS = ["accent-base", "status-warn", "fg-dim", "border-default", "bg-elevated", "border-strong", "fg-primary"] as const;

function label(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export default function SpendChart({ daily, mode }: { daily: SpendDay[]; mode: "cost" | "tokens" }) {
  const c = useThemeColors(TOKENS);
  const line = mode === "cost" ? c["accent-base"] : c["status-warn"];
  const data = daily.map((d) => ({ ...d, label: label(d.day), value: mode === "cost" ? d.cost : d.tokens }));
  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="spend-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={line} stopOpacity={0.35} />
            <stop offset="100%" stopColor={line} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={c["border-default"]} strokeDasharray="2 4" vertical={false} />
        <XAxis dataKey="label" tick={{ fill: c["fg-dim"], fontSize: 10 }} tickLine={false} axisLine={{ stroke: c["border-default"] }} minTickGap={24} />
        <YAxis tick={{ fill: c["fg-dim"], fontSize: 10 }} tickLine={false} axisLine={false} width={52}
          tickFormatter={(v: number) => (mode === "cost" ? money(v) : compact(v))} />
        <Tooltip
          cursor={{ fill: c["accent-base"], fillOpacity: 0.08, stroke: c["border-strong"] }}
          content={({ active, payload }) => {
            const d = active && payload?.[0]?.payload as (SpendDay & { label: string }) | undefined;
            if (!d) return null;
            return (
              <div className="rounded-md border border-[hsl(var(--border-strong))] bg-[hsl(var(--bg-elevated))] px-2.5 py-1.5 font-mono text-[11px] text-[hsl(var(--fg-secondary))]">
                <div className="text-[hsl(var(--fg-primary))]">{d.label} · {money(d.cost)} · {compact(d.tokens)} tok</div>
                <div className="text-[hsl(var(--fg-dim))]">{d.sessions} session{d.sessions === 1 ? "" : "s"}</div>
                {d.top.map((t) => <div key={t.model} className="truncate">{t.model} {money(t.cost)}</div>)}
              </div>
            );
          }}
        />
        <Area type="monotone" dataKey="value" stroke={line} strokeWidth={1.6} fill="url(#spend-fill)" isAnimationActive={false}
          activeDot={{ r: 3, fill: line, stroke: c["fg-primary"], strokeWidth: 1 }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
