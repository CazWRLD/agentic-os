"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, CreditCard, ExternalLink, History, KeyRound, Loader2, LogIn, Play, RotateCw,
  ShieldCheck, Undo2, Wand2, X,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { checkKey } from "@/lib/env-file";
import {
  agoWords, lowCredits, nextStep, type ProbeRow, type ProviderInfo, type SignInSummary, signInLine, STATUS_TEXT, statusLine, type Tone,
} from "@/lib/backups-catalog";

/**
 * Model backups: the main model and every fallback in Hermes' order, each with a live status, a
 * test button and a guided fix (OpenRouter browser sign-in with no key copying, Hermes sign-ins for
 * Claude / Nous / ChatGPT, a checked masked paste for the rest, billing links when credits run out).
 * Keys are never shown: only a prefix and a length.
 */

type Row = { index: number; role: "primary" | "fallback"; provider: string; model: string; base_url: string | null; id: string; info: ProviderInfo; result: ProbeRow | null; signIn: SignInSummary | null };
type TestJob = { id: string; live: boolean; only: number[] | null; started: number; ended?: number; state: "running" | "done" | "failed"; error?: string };
type EnvBackup = { id: string; at: number; reason: string; keys: number; restores: string[]; removes: string[]; changed: string[] };
type Overview = {
  chain: Row[];
  lastTest: { at: number; live: boolean; ok: boolean; error?: string } | null;
  test: TestJob | null;
  keys: { name: string; set: boolean; masked: string | null; fromProcess: boolean; signIn: string | null }[];
  problems: { name: string; problem: string }[];
  guard: { state: "ok" | "lost" | "missing"; lost: string[]; since?: number; restoreId?: string; keys: number };
  backups: EnvBackup[];
  restart: {
    needed: boolean; changedAt: number | null; changed: string | null; gatewayStartedAt: number | null; tray: boolean;
    job: { state: string; action: string; message: string } | null; threads: { thread_id: string; title: string }[]; activeAgents: number; gatewayUp: boolean;
  };
};
type SignInJob = { id: string; provider: string; state: "running" | "done" | "failed" | "cancelled"; url?: string; code?: string; prompt?: string; lines: string[]; error?: string };

const TONE: Record<Tone, string> = {
  ok: "text-emerald-400 border-emerald-500/40 bg-emerald-500/10",
  warn: "text-amber-300 border-amber-500/40 bg-amber-500/10",
  bad: "text-red-400 border-red-500/40 bg-red-500/10",
  muted: "text-muted-foreground border-[hsl(var(--border-default))] bg-transparent",
};

const NEEDS_FIX = new Set(["auth_invalid", "not_configured", "no_credits"]);
const nowS = () => Math.floor(Date.now() / 1000);
const when = (ms: number) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** One wizard step: a provider (by how it connects) that needs something from the user. */
type Step = { key: string; info: ProviderInfo; rows: Row[]; need: "connect" | "credits" };

function stepsFor(rows: Row[]): Step[] {
  const out = new Map<string, Step>();
  for (const r of rows) {
    const st = r.result?.status;
    if (!st || !NEEDS_FIX.has(st) || (!r.info.methods.length && st !== "no_credits")) continue;
    const need: Step["need"] = st === "no_credits" ? "credits" : "connect";
    const key = `${r.info.envVar ?? r.info.hermesOauth ?? r.provider}:${need}`;
    const s = out.get(key);
    if (s) s.rows.push(r);
    else out.set(key, { key, info: r.info, rows: [r], need });
  }
  return [...out.values()];
}

export function BackupsPanel({ token, agent }: { token: string; agent: string }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wizard, setWizard] = useState<Step[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const auth = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);

  const load = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    let busy = false;
    try {
      const r = await fetch("/api/backups", { headers: auth, cache: "no-store" });
      const d = (await r.json()) as Overview & { error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setData(d);
      setError(null);
      busy = d.test?.state === "running" || d.restart.job?.state === "running";
    } catch (e) {
      setError((e as Error).message);
      busy = true;
    }
    timer.current = setTimeout(load, busy ? 2000 : 30_000);
  }, [auth]);

  useEffect(() => {
    void load();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [load]);

  const post = useCallback(async (body: object) => {
    const r = await fetch("/api/backups", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: r.ok && d.ok !== false, ...d } as { ok: boolean; error?: string } & Record<string, unknown>;
  }, [auth]);

  const test = useCallback(async (only?: number[], live = true) => {
    await post({ action: "test", live, only });
    void load();
  }, [post, load]);

  // First visit with nothing cached: a quick no-request check fills in "not set up" vs "found".
  const autoChecked = useRef(false);
  useEffect(() => {
    if (!data || autoChecked.current || data.test?.state === "running") return;
    autoChecked.current = true;
    if (data.chain.some((r) => !r.result)) void test(undefined, false);
  }, [data, test]);

  const running = data?.test?.state === "running";
  const fixable = data ? stepsFor(data.chain) : [];
  const now = nowS();
  const lastLive = data?.chain.reduce((m, r) => (r.result?.live ? Math.max(m, r.result.checked_at) : m), 0) ?? 0;

  return (
    <div className="space-y-4">
      {error && !data && <p className="text-sm text-red-400">Couldn&apos;t load the backups: {error}</p>}
      {!data && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Reading the model chain…</p>}

      {data && (
        <>
          <RestartBar data={data} post={post} reload={load} agent={agent} />
          <GuardBar data={data} post={post} reload={load} />
          {data.problems.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
              <p className="mb-1 flex items-center gap-1.5 font-medium text-amber-300"><AlertTriangle className="h-3.5 w-3.5" /> Problems in the settings file</p>
              <ul className="space-y-0.5 text-[hsl(var(--fg-primary))]">
                {data.problems.map((p, i) => <li key={i}>{p.problem}</li>)}
              </ul>
            </div>
          )}

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
              <div>
                <CardTitle className="text-sm font-medium">Main model and backups</CardTitle>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {agent} tries these top to bottom. {lastLive ? `Last tested ${agoWords(now - lastLive)}.` : "Not tested yet."}
                  {data.lastTest && !data.lastTest.ok && data.lastTest.error ? ` Last test failed: ${data.lastTest.error}` : ""}
                </p>
              </div>
              <div className="dense flex flex-wrap items-center gap-2">
                {fixable.length > 0 && (
                  <button type="button" onClick={() => setWizard(fixable)} disabled={running}
                    className="flex h-8 items-center gap-1.5 rounded-md border border-[hsl(var(--accent-base)/0.5)] bg-[hsl(var(--accent-base)/0.15)] px-3 text-xs font-medium disabled:opacity-50">
                    <Wand2 className="h-3.5 w-3.5" /> Fix {fixable.length} step{fixable.length === 1 ? "" : "s"}
                  </button>
                )}
                <button type="button" onClick={() => test()} disabled={running}
                  className="flex h-8 items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-3 text-xs font-medium hover:bg-[hsl(var(--bg-hover,0_0%_50%)/0.1)] disabled:opacity-50">
                  {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  {running ? (data.test?.live ? "Testing every model…" : "Checking…") : "Test all"}
                </button>
              </div>
            </CardHeader>
            <CardContent>
              {running && data.test?.live && (
                <p className="mb-3 text-xs text-muted-foreground">Sending one tiny request to each model (“Reply with exactly: OK”). Takes up to a minute.</p>
              )}
              <ol className="divide-y divide-[hsl(var(--border-default))]">
                {data.chain.map((r) => (
                  <ChainItem key={`${r.index}:${r.id}`} row={r} now={now} running={running}
                    onTest={() => test([r.index])} onFix={() => setWizard(stepsFor([r]).length ? stepsFor([r]) : [{ key: r.id, info: r.info, rows: [r], need: "connect" }])}
                    onOpen={(url) => post({ action: "open", url })} />
                ))}
              </ol>
              {!data.chain.length && <p className="text-sm text-muted-foreground">No model is configured in Hermes yet.</p>}
            </CardContent>
          </Card>

          {wizard && (
            <Wizard steps={wizard} post={post} chain={data.chain} onTest={test}
              onClose={() => { setWizard(null); void load(); }} />
          )}

          <KeysCard data={data} />
          <BackupsCard data={data} post={post} reload={load} />
        </>
      )}
    </div>
  );
}

// --------------------------------------------------------------------------

function ChainItem({ row, now, running, onTest, onFix, onOpen }: {
  row: Row; now: number; running: boolean; onTest: () => void; onFix: () => void; onOpen: (url: string) => void;
}) {
  const r = row.result;
  const st = r?.status ?? "unchecked";
  const tone = STATUS_TEXT[st]?.tone ?? "muted";
  const step = r ? nextStep(r, row.info) : null;
  const broke = st !== "working" && st !== "unchecked";
  const low = r ? lowCredits(r) : false;
  const credits = r?.credits && typeof r.credits.balance === "number" ? r.credits.balance : null;
  return (
    <li className="py-2.5 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="w-10 shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">{row.role === "primary" ? "Main" : `#${row.index}`}</span>
            <span className="truncate font-mono text-[hsl(var(--fg-primary))]" title={`${row.provider} · ${row.model}`}>{row.model || row.provider}</span>
          </div>
          <div className="ml-12 mt-0.5 text-muted-foreground">
            {row.info.name}
            {row.signIn?.signedIn && <> · <span title="Hermes keeps this sign-in itself (auth.json), so nothing is needed in the settings file">signed in</span></>}
            {r && <> · checked {agoWords(now - r.checked_at)}{r.live ? "" : " (no request sent)"}</>}
            {credits !== null && <> · balance ${credits.toFixed(2)}</>}
          </div>
        </div>
        <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[11px]", TONE[tone])}>{r ? statusLine(r, now) : "Not tested yet"}</span>
      </div>
      {(broke || low) && (
        <div className="ml-12 mt-1 space-y-1">
          {r?.detail && <p className="break-words text-[11px] text-muted-foreground/80">{r.detail}</p>}
          {step && <p className="text-[hsl(var(--fg-primary))]">{step}</p>}
        </div>
      )}
      <div className="dense ml-12 mt-1.5 flex flex-wrap gap-1.5">
        <SmallBtn onClick={onTest} disabled={running} icon={Play}>Test</SmallBtn>
        {(st === "auth_invalid" || st === "not_configured" || (!r && !row.signIn?.signedIn)) && row.info.methods.length > 0 && <SmallBtn onClick={onFix} icon={row.info.methods[0] === "paste" ? KeyRound : LogIn}>{row.info.methods[0] === "paste" ? "Replace key" : "Sign in"}</SmallBtn>}
        {row.info.billingUrl && (low || st === "no_credits") && <SmallBtn onClick={() => onOpen(row.info.billingUrl!)} icon={CreditCard} strong>Add credits</SmallBtn>}
      </div>
    </li>
  );
}

function SmallBtn({ onClick, disabled, icon: Icon, children, strong }: {
  onClick: () => void; disabled?: boolean; icon: typeof Play; children: React.ReactNode; strong?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={cn("flex h-7 items-center gap-1 rounded border px-2 text-[11px] disabled:opacity-50",
        strong ? "border-amber-500/50 bg-amber-500/15 text-amber-200" : "border-[hsl(var(--border-default))] hover:bg-[hsl(var(--accent-base)/0.1)]")}>
      <Icon className="h-3 w-3" /> {children}
    </button>
  );
}

// --------------------------------------------------------------------------
// Restart and settings-file guard
// --------------------------------------------------------------------------

type Post = (body: object) => Promise<{ ok: boolean; error?: string } & Record<string, unknown>>;

function RestartBar({ data, post, reload, agent }: { data: Overview; post: Post; reload: () => void; agent: string }) {
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const r = data.restart;
  const job = r.job?.action === "restart" ? r.job : null;
  if (!r.needed && job?.state !== "running" && !msg) return null;
  const busy = r.threads.length + (r.activeAgents > r.threads.length ? r.activeAgents - r.threads.length : 0);
  const go = async (force: boolean) => {
    setMsg(null);
    const out = await post({ action: "restart", confirm: true, force });
    if (!out.ok) setMsg(out.error ?? "Couldn't ask for the restart.");
    else { setAsk(false); setMsg(`Restarting ${agent}. Replies pause for a minute or two.`); }
    reload();
  };
  return (
    <div className="rounded-md border border-[hsl(var(--accent-base)/0.4)] bg-[hsl(var(--accent-base)/0.1)] px-3 py-2 text-xs">
      {job?.state === "running" ? (
        <p className="flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {job.message || `Restarting ${agent}…`}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <RotateCw className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--accent-base))]" />
            <span className="flex-1">
              {r.needed
                ? <><span className="font-medium">{agent} is still using the old credentials.</span> {r.changed ? `(${r.changed}${r.changedAt ? `, ${when(r.changedAt)}` : ""}.)` : ""} Restart {agent} so the backups use the new ones.</>
                : msg}
            </span>
            {r.needed && !ask && (
              <button type="button" onClick={() => setAsk(true)} disabled={!r.tray}
                className="h-7 rounded border border-[hsl(var(--accent-base)/0.6)] px-2 text-[11px] font-medium disabled:opacity-50">Restart {agent}…</button>
            )}
          </div>
          {!r.tray && r.needed && <p className="mt-1 text-amber-300">The Dark Horse tray app isn&apos;t running, and it&apos;s what restarts {agent}.</p>}
          {ask && (
            <div className="mt-2 space-y-2 rounded border border-[hsl(var(--border-default))] p-2">
              {busy > 0 ? (
                <div className="text-amber-300">
                  <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-3.5 w-3.5" /> {busy} thread{busy === 1 ? " is" : "s are"} working right now. A restart cuts {busy === 1 ? "it" : "them"} off mid-reply.</p>
                  {r.threads.length > 0 && <ul className="ml-5 mt-1 list-disc text-[hsl(var(--fg-primary))]">{r.threads.slice(0, 6).map((t) => <li key={t.thread_id}>{t.title}</li>)}</ul>}
                  <p className="mt-1 text-muted-foreground">Safer: wait until they finish. Chats cut off can be picked up again with “continue”.</p>
                </div>
              ) : (
                <p>Nothing is running, so this is a good moment. Replies pause for a minute or two.</p>
              )}
              <div className="dense flex gap-2">
                <button type="button" onClick={() => go(busy > 0)}
                  className={cn("h-7 rounded border px-2 text-[11px] font-medium", busy > 0 ? "border-red-500/50 bg-red-500/15 text-red-300" : "border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--accent-base)/0.2)]")}>
                  {busy > 0 ? `Restart anyway (cuts off ${busy})` : "Restart now"}
                </button>
                <button type="button" onClick={() => setAsk(false)} className="h-7 rounded border border-[hsl(var(--border-default))] px-2 text-[11px]">Not now</button>
              </div>
            </div>
          )}
          {msg && r.needed && <p className="mt-1 text-amber-300">{msg}</p>}
        </>
      )}
    </div>
  );
}

function GuardBar({ data, post, reload }: { data: Overview; post: Post; reload: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const g = data.guard;
  if (g.state === "ok") return msg ? <p className="text-xs text-emerald-400">{msg}</p> : null;
  const from = data.backups.find((b) => b.id === g.restoreId);
  return (
    <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs">
      <p className="flex items-center gap-1.5 font-medium text-red-300"><AlertTriangle className="h-3.5 w-3.5" />
        {g.state === "missing" ? "Celeste's settings file (.env) is gone." : `${g.lost.length} setting${g.lost.length === 1 ? "" : "s"} disappeared from the settings file${g.since ? ` since ${when(g.since)}` : ""}.`}
      </p>
      <p className="mt-0.5 font-mono text-[11px] text-[hsl(var(--fg-primary))]">{g.lost.slice(0, 12).join(", ")}{g.lost.length > 12 ? ` and ${g.lost.length - 12} more` : ""}</p>
      <div className="dense mt-2 flex flex-wrap gap-2">
        {g.restoreId ? (
          <button type="button" className="h-7 rounded border border-red-500/50 px-2 text-[11px] font-medium"
            onClick={async () => { const r = await post({ action: "restore", id: g.restoreId }); setMsg(r.ok ? "Restored. The file you had is kept as a backup." : r.error ?? "Restore failed."); reload(); }}>
            <Undo2 className="mr-1 inline h-3 w-3" /> Restore the copy from {from ? when(from.at) : "before"}
          </button>
        ) : <span className="text-muted-foreground">No backup has those settings, so there&apos;s nothing to restore them from.</span>}
        <button type="button" className="h-7 rounded border border-[hsl(var(--border-default))] px-2 text-[11px]"
          onClick={async () => { await post({ action: "accept-env" }); reload(); }}>They were removed on purpose</button>
      </div>
      {msg && <p className="mt-1">{msg}</p>}
    </div>
  );
}

// --------------------------------------------------------------------------
// The guided fix, one step at a time
// --------------------------------------------------------------------------

function Wizard({ steps, post, chain, onTest, onClose }: {
  steps: Step[]; post: Post; chain: Row[]; onTest: (only?: number[], live?: boolean) => Promise<void>; onClose: () => void;
}) {
  const [i, setI] = useState(0);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const last = i >= steps.length;
  const step = steps[Math.min(i, steps.length - 1)];
  const finished = (k: string) => setDone((d) => ({ ...d, [k]: true }));
  const live = (s: Step) => chain.filter((r) => s.rows.some((x) => x.id === r.id));
  return (
    <Card className="border-[hsl(var(--accent-base)/0.5)]">
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="flex items-center gap-2 text-sm font-medium"><Wand2 className="h-4 w-4" />
          {last ? "All steps done" : `Step ${i + 1} of ${steps.length}: ${step.need === "credits" ? `Add credits on ${step.info.name}` : `Connect ${step.info.name}`}`}
        </CardTitle>
        <button type="button" onClick={onClose} className="dense opacity-70 hover:opacity-100" aria-label="Close"><X className="h-4 w-4" /></button>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {last ? (
          <div className="space-y-2">
            <p>Every step has been through. Test everything once more so the list shows where things stand, then restart Celeste (the banner at the top) so she uses the new credentials.</p>
            <div className="dense flex gap-2">
              <button type="button" onClick={async () => { await onTest(); onClose(); }} className="flex h-8 items-center gap-1.5 rounded-md border border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--accent-base)/0.2)] px-3 text-xs font-medium"><Play className="h-3.5 w-3.5" /> Test all and close</button>
            </div>
          </div>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Used by: {step.rows.map((r) => (r.role === "primary" ? `main model (${r.model})` : `#${r.index} ${r.model}`)).join(", ")}
            </p>
            {step.need === "connect" && <AlreadySignedIn rows={step.rows} />}
            {step.need === "credits"
              ? <CreditsStep step={step} post={post} onTest={() => onTest(step.rows.map((r) => r.index))} rows={live(step)} />
              : <ConnectStep step={step} post={post} onDone={() => { finished(step.key); void onTest(step.rows.map((r) => r.index)); }} rows={live(step)} />}
            {done[step.key] && <p className="flex items-center gap-1.5 text-xs text-emerald-400"><Check className="h-3.5 w-3.5" /> Saved. Testing it now; the result shows in the list.</p>}
          </>
        )}
        <div className="dense flex items-center justify-between border-t border-[hsl(var(--border-default))] pt-2">
          <button type="button" disabled={i === 0} onClick={() => setI(i - 1)} className="flex h-8 items-center gap-1 rounded px-2 text-xs disabled:opacity-40"><ArrowLeft className="h-3.5 w-3.5" /> Back</button>
          {!last && (
            <button type="button" onClick={() => setI(i + 1)} className="flex h-8 items-center gap-1 rounded border border-[hsl(var(--border-default))] px-3 text-xs">
              {done[step.key] ? "Next" : "Skip for now"} <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Says so when Hermes already holds a sign-in for this provider, so nobody signs in twice by accident. */
function AlreadySignedIn({ rows }: { rows: Row[] }) {
  const s = rows.find((r) => r.signIn?.signedIn)?.signIn;
  const line = signInLine(s);
  if (!line) return null;
  const bad = rows.some((r) => r.result?.status === "auth_invalid" || r.result?.status === "not_configured");
  return bad ? (
    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
      Hermes already has a stored sign-in here ({line.replace(/^signed in through Hermes · ?/, "") || "sign-in"}), but the last test refused it. Signing in again replaces it.
    </p>
  ) : (
    <p className="flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-300">
      <ShieldCheck className="h-3.5 w-3.5" /> Already {line}. You only need this step if its test fails.
    </p>
  );
}

function StepResult({ rows }: { rows: Row[] }) {
  const now = nowS();
  return (
    <ul className="space-y-0.5 text-xs">
      {rows.map((r) => {
        const st = r.result?.status ?? "unchecked";
        return (
          <li key={r.id} className="flex justify-between gap-2">
            <span className="truncate font-mono">{r.model}</span>
            <span className={cn(TONE[STATUS_TEXT[st].tone].split(" ")[0])}>{r.result ? statusLine(r.result, now) : "Not tested yet"}</span>
          </li>
        );
      })}
    </ul>
  );
}

function CreditsStep({ step, post, onTest, rows }: { step: Step; post: Post; onTest: () => void; rows: Row[] }) {
  return (
    <div className="space-y-2">
      <p>The {step.info.name} account is out of credits, so these backups can&apos;t answer. Top it up in your browser, then come back and test.</p>
      <div className="dense flex flex-wrap gap-2">
        {step.info.billingUrl && (
          <button type="button" onClick={() => post({ action: "open", url: step.info.billingUrl })}
            className="flex h-8 items-center gap-1.5 rounded-md border border-amber-500/50 bg-amber-500/15 px-3 text-xs font-medium text-amber-200">
            <CreditCard className="h-3.5 w-3.5" /> Open {step.info.name} billing <ExternalLink className="h-3 w-3" />
          </button>
        )}
        <button type="button" onClick={onTest} className="flex h-8 items-center gap-1.5 rounded-md border border-[hsl(var(--border-default))] px-3 text-xs"><Play className="h-3.5 w-3.5" /> I&apos;ve added credits: test again</button>
      </div>
      <StepResult rows={rows} />
    </div>
  );
}

function ConnectStep({ step, post, onDone, rows }: { step: Step; post: Post; onDone: () => void; rows: Row[] }) {
  const methods = step.info.methods;
  const [mode, setMode] = useState(methods[0]);
  useEffect(() => setMode(methods[0]), [step.key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!methods.length) return <p className="text-xs text-muted-foreground">{step.info.local ? "This model runs on this computer. Start its server (Ollama) and test again." : "There's nothing to sign in to for this entry; check it in Hermes' config."}</p>;
  return (
    <div className="space-y-3">
      {methods.length > 1 && (
        <div className="dense flex gap-1 text-xs">
          {methods.map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={cn("h-7 rounded border px-2", m === mode ? "border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--accent-base)/0.15)]" : "border-[hsl(var(--border-default))] opacity-70")}>
              {m === "paste" ? "Paste a key" : "Sign in (recommended)"}
            </button>
          ))}
        </div>
      )}
      {mode === "openrouter-pkce" && <OpenRouterSignIn post={post} onDone={onDone} />}
      {mode === "hermes-oauth" && <HermesSignIn info={step.info} post={post} onDone={onDone} />}
      {mode === "paste" && <PasteKey info={step.info} post={post} onDone={onDone} />}
      <StepResult rows={rows} />
    </div>
  );
}

function OpenRouterSignIn({ post, onDone }: { post: Post; onDone: () => void }) {
  const [s, setS] = useState<{ nonce?: string; url?: string; opened?: boolean; state?: string; error?: string; masked?: string; credits?: number | null }>({});
  const doneOnce = useRef(false);
  useEffect(() => {
    if (!s.nonce || s.state === "done" || s.state === "failed") return;
    const t = setInterval(async () => {
      const r = await post({ action: "openrouter-status", nonce: s.nonce });
      const st = r.state as { state: string; error?: string; masked?: string; credits?: number | null } | undefined;
      if (!r.ok || !st) { setS((x) => ({ ...x, state: "failed", error: r.error ?? "The sign-in expired." })); return; }
      setS((x) => ({ ...x, state: st.state, error: st.error, masked: st.masked, credits: st.credits }));
      if (st.state === "done" && !doneOnce.current) { doneOnce.current = true; onDone(); }
    }, 2000);
    return () => clearInterval(t);
  }, [s.nonce, s.state, post, onDone]);
  const start = async () => {
    doneOnce.current = false;
    const r = await post({ action: "openrouter-start" });
    if (!r.ok) return setS({ state: "failed", error: r.error });
    setS({ nonce: r.nonce as string, url: r.url as string, opened: !!r.opened, state: "waiting" });
  };
  return (
    <div className="space-y-2 text-xs">
      <p>Sign in on openrouter.ai and approve Dark Horse. OpenRouter hands the new key straight to this app, which saves it as <span className="font-mono">OPENROUTER_API_KEY</span>. Nothing to copy or paste.</p>
      {(!s.state || s.state === "failed") && (
        <button type="button" onClick={start} className="flex h-8 items-center gap-1.5 rounded-md border border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--accent-base)/0.2)] px-3 font-medium">
          <LogIn className="h-3.5 w-3.5" /> {s.state === "failed" ? "Try again" : "Sign in with OpenRouter"}
        </button>
      )}
      {(s.state === "waiting" || s.state === "exchanging") && (
        <div className="space-y-1">
          <p className="flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {s.state === "exchanging" ? "Saving the key…" : "Waiting for you to approve in the browser…"}</p>
          {s.url && <a href={s.url} target="_blank" rel="noreferrer noopener" className="text-[hsl(var(--accent-base))] underline">{s.opened ? "Browser didn't open? Open the sign-in page" : "Open the sign-in page"}</a>}
        </div>
      )}
      {s.state === "done" && (
        <p className="flex items-center gap-1.5 text-emerald-400"><ShieldCheck className="h-3.5 w-3.5" /> Connected. Saved {s.masked}{typeof s.credits === "number" ? ` · balance $${s.credits.toFixed(2)}` : ""}.</p>
      )}
      {s.state === "done" && typeof s.credits === "number" && s.credits < 1 && (
        <p className="text-amber-300">The balance is low, so OpenRouter may still refuse paid models. <button type="button" className="underline" onClick={() => post({ action: "open", url: "https://openrouter.ai/settings/credits" })}>Add credits</button></p>
      )}
      {s.error && <p className="text-red-400">{s.error}</p>}
    </div>
  );
}

function HermesSignIn({ info, post, onDone }: { info: ProviderInfo; post: Post; onDone: () => void }) {
  const [job, setJob] = useState<SignInJob | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const doneOnce = useRef(false);
  useEffect(() => {
    if (!job || job.state !== "running") return;
    const t = setInterval(async () => {
      const r = await post({ action: "signin-status", id: job.id });
      if (r.ok && r.job) {
        const j = r.job as SignInJob;
        setJob(j);
        if (j.state === "done" && !doneOnce.current) { doneOnce.current = true; onDone(); }
      }
    }, 1500);
    return () => clearInterval(t);
  }, [job, post, onDone]);
  useEffect(() => () => { if (job?.state === "running") void post({ action: "signin-cancel", id: job.id }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const start = async () => {
    setErr(null);
    doneOnce.current = false;
    const r = await post({ action: "signin-start", provider: info.hermesOauth });
    if (!r.ok) return setErr(r.error ?? "Couldn't start the sign-in.");
    setJob(r.job as SignInJob);
  };
  const send = async () => {
    const r = await post({ action: "signin-answer", id: job!.id, text: code });
    setCode("");
    if (!r.ok) setErr(r.error ?? "Couldn't send that.");
  };
  return (
    <div className="space-y-2 text-xs">
      <p>Hermes opens {info.name}&apos;s sign-in page in your browser. Approve it there; the sign-in lands in Hermes&apos; own credential store.</p>
      {(!job || job.state !== "running") && job?.state !== "done" && (
        <button type="button" onClick={start} className="flex h-8 items-center gap-1.5 rounded-md border border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--accent-base)/0.2)] px-3 font-medium">
          <LogIn className="h-3.5 w-3.5" /> {job ? "Try again" : `Sign in to ${info.name}`}
        </button>
      )}
      {job?.state === "running" && (
        <div className="space-y-2 rounded border border-[hsl(var(--border-default))] p-2">
          <p className="flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for you to approve in the browser…</p>
          {job.url && <button type="button" className="text-[hsl(var(--accent-base))] underline" onClick={() => post({ action: "open", url: job.url })}>Open the sign-in page</button>}
          {job.code && <p>If it asks for a code, enter <span className="rounded bg-[hsl(var(--accent-base)/0.15)] px-1.5 py-0.5 font-mono text-sm tracking-widest">{job.code}</span></p>}
          {job.prompt && (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              <input type="password" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)}
                placeholder={job.prompt.replace(/:$/, "")} aria-label={job.prompt}
                className="min-w-0 flex-1 rounded border border-[hsl(var(--border-default))] bg-transparent px-2 py-1 font-mono" />
              <button type="submit" disabled={!code.trim()} className="dense h-8 rounded border border-[hsl(var(--accent-base)/0.6)] px-3 disabled:opacity-50">Send</button>
            </form>
          )}
          <details className="text-muted-foreground"><summary className="cursor-pointer">What Hermes says</summary>
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[10px]">{job.lines.join("\n")}</pre>
          </details>
          <button type="button" onClick={() => post({ action: "signin-cancel", id: job.id })} className="dense text-muted-foreground underline">Cancel</button>
        </div>
      )}
      {job?.state === "done" && <p className="flex items-center gap-1.5 text-emerald-400"><ShieldCheck className="h-3.5 w-3.5" /> Signed in to {info.name}.</p>}
      {(job?.state === "failed" || job?.state === "cancelled") && <p className="text-red-400">{job.error || "The sign-in didn't finish."}</p>}
      {err && <p className="text-red-400">{err}</p>}
    </div>
  );
}

function PasteKey({ info, post, onDone }: { info: ProviderInfo; post: Post; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const check = value ? checkKey(value, info.format) : null;
  const save = async () => {
    if (!check?.ok || !info.envVar) return;
    setBusy(true);
    const r = await post({ action: "save-key", env: info.envVar, value });
    setBusy(false);
    if (r.ok) { setValue(""); setMsg({ ok: true, text: `Saved ${r.masked as string} as ${info.envVar}. A copy of the file from before was kept.` }); onDone(); }
    else setMsg({ ok: false, text: r.error ?? "Not saved." });
  };
  if (!info.envVar) return <p className="text-xs text-muted-foreground">This provider doesn&apos;t take a pasted key.</p>;
  return (
    <form className="space-y-2 text-xs" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p>
        Create a key{info.keysUrl ? <> on <button type="button" className="text-[hsl(var(--accent-base))] underline" onClick={() => post({ action: "open", url: info.keysUrl })}>{info.name}&apos;s keys page</button></> : ""}, copy only the key, and paste it here.
        It goes into <span className="font-mono">{info.envVar}</span> and nothing else in the file changes.
      </p>
      <div className="flex gap-2">
        <input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => { setValue(e.target.value); setMsg(null); }}
          placeholder={`${info.name} key`} aria-label={`${info.name} key`} name="backup-key"
          className="min-w-0 flex-1 rounded border border-[hsl(var(--border-default))] bg-transparent px-2 py-1.5 font-mono" />
        <button type="submit" disabled={!check?.ok || busy} className="dense flex h-9 items-center gap-1.5 rounded border border-[hsl(var(--accent-base)/0.6)] bg-[hsl(var(--accent-base)/0.2)] px-3 font-medium disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />} Save key
        </button>
      </div>
      {check && (check.ok
        ? <p className="text-emerald-400">Looks right: {check.masked}.</p>
        : <p className="text-red-400">{check.error}</p>)}
      {msg && <p className={msg.ok ? "text-emerald-400" : "text-red-400"}>{msg.text}</p>}
    </form>
  );
}

// --------------------------------------------------------------------------
// Keys (masked) and settings-file backups
// --------------------------------------------------------------------------

function KeysCard({ data }: { data: Overview }) {
  if (!data.keys.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-sm font-medium">Keys the chain reads</CardTitle></CardHeader>
      <CardContent>
        <ul className="space-y-1 text-xs">
          {data.keys.map((k) => (
            <li key={k.name} className="flex justify-between gap-3">
              <span className="font-mono">{k.name}</span>
              <span className={k.set || k.signIn ? "text-muted-foreground" : "text-amber-300"}>
                {k.set ? k.masked : k.signIn ? `empty here, ${k.signIn}` : k.fromProcess ? "set outside the file" : "empty, and no sign-in covers it"}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-muted-foreground">Only the start of each key and its length are ever shown.</p>
      </CardContent>
    </Card>
  );
}

function BackupsCard({ data, post, reload }: { data: Overview; post: Post; reload: () => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2 text-sm font-medium"><History className="h-4 w-4" /> Settings file backups</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-xs">
        <p className="text-muted-foreground">A copy of the settings file (.env) is kept before every change made here, and whenever it changes on its own. Restoring keeps the current file as a backup too.</p>
        {!data.backups.length && <p className="text-muted-foreground">No backups yet.</p>}
        <ul className="divide-y divide-[hsl(var(--border-default))]">
          {data.backups.map((b) => {
            const same = !b.restores.length && !b.removes.length && !b.changed.length;
            return (
              <li key={b.id} className="py-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{when(b.at)} <span className="text-muted-foreground">· {b.reason.replace(/-/g, " ")} · {b.keys} settings</span></span>
                  {same ? <span className="text-muted-foreground">same as now</span> : confirm === b.id ? (
                    <span className="dense flex gap-1.5">
                      <button type="button" className="h-7 rounded border border-red-500/50 bg-red-500/10 px-2 text-[11px]"
                        onClick={async () => { const r = await post({ action: "restore", id: b.id }); setConfirm(null); setMsg(r.ok ? "Restored. Restart Celeste to use it." : r.error ?? "Restore failed."); reload(); }}>Restore it</button>
                      <button type="button" className="h-7 rounded border border-[hsl(var(--border-default))] px-2 text-[11px]" onClick={() => setConfirm(null)}>Cancel</button>
                    </span>
                  ) : (
                    <button type="button" className="dense h-7 rounded border border-[hsl(var(--border-default))] px-2 text-[11px]" onClick={() => setConfirm(b.id)}><Undo2 className="mr-1 inline h-3 w-3" />Restore…</button>
                  )}
                </div>
                {!same && (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {b.restores.length > 0 && <>Brings back {b.restores.join(", ")}. </>}
                    {b.removes.length > 0 && <span className="text-amber-300">Removes {b.removes.join(", ")}. </span>}
                    {b.changed.length > 0 && <>Changes {b.changed.join(", ")}.</>}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        {msg && <p className="text-emerald-400">{msg}</p>}
      </CardContent>
    </Card>
  );
}
