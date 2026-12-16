"use client";
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";

type Provider = { provider: string; model: string | null; role: "primary" | "fallback"; state: "ok" | "down" | "unknown"; reason?: string; fix?: string };

const WORD = { ok: "Ready", down: "Can't answer", unknown: "Not checked yet" } as const;

/** The main model and every backup, with what's wrong and the command that fixes it. */
export function ModelsCard({ agent }: { agent: string }) {
  const [list, setList] = useState<Provider[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let on = true;
    const load = async () => {
      try {
        const h = (await (await fetch("/api/health?full=1", { cache: "no-store" })).json()) as { model?: { providers?: Provider[] } };
        if (on) { setList(h.model?.providers ?? []); setError(false); }
      } catch {
        if (on) setError(true);
      }
    };
    void load();
    const t = setInterval(load, 60_000);
    return () => { on = false; clearInterval(t); };
  }, []);

  const down = list?.filter((p) => p.state === "down").length ?? 0;
  return (
    <Card>
      <CardHeader><CardTitle className="text-sm font-medium">Models and backups</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          {agent} tries these in order. {list && (down ? `${down} of ${list.length} can't answer right now.` : "No problems found.")}
        </p>
        <a href="/backups" className="inline-block text-xs text-[hsl(var(--accent-base))] underline-offset-2 hover:underline">
          Test, sign in and fix backups step by step →
        </a>
        {!list && <p className="text-xs text-muted-foreground">{error ? "Couldn't check the models. Trying again in a minute." : "Checking…"}</p>}
        <ul className="space-y-2">
          {list?.map((p, i) => (
            <li key={`${i}:${p.provider}:${p.model}`} className="text-xs">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate font-mono" title={`${p.provider} · ${p.model ?? ""}`}>{p.model ?? p.provider}</span>
                <span className={cn("shrink-0", p.state === "down" ? "text-red-400" : p.state === "ok" ? "text-emerald-400" : "text-muted-foreground")}>
                  {p.role === "primary" ? "Main · " : ""}{WORD[p.state]}
                </span>
              </div>
              {p.state === "down" && <p className="mt-0.5 text-muted-foreground">{p.reason} {p.fix?.replaceAll("`", "")}</p>}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
