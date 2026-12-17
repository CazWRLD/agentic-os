import { NextRequest, NextResponse } from "next/server";
import { validateToken } from "@/lib/auth";
import { hermes } from "@/lib/hermes";
import { summaries } from "@/lib/chat-runs";
import { currentJob, jobRunning, requestJob, trayAlive } from "@/lib/celeste-ops";
import { checkKey, envProblems, envValue, maskSecret } from "@/lib/env-file";
import { signInLine } from "@/lib/backups-catalog";
import { acceptEnvNames, envGuard, listEnvBackups, readEnvText, restoreEnvBackup, writeEnvKey } from "@/lib/env-store";
import {
  answerSignIn, cancelSignIn, currentTest, gatewayStartedAt, getSignIn, markChanged, openInBrowser, openRouterState,
  readChain, readSignIns, readStatus, scrub, signInView, startOpenRouter, startSignIn, startTest,
} from "@/lib/backups";

export const dynamic = "force-dynamic";

/**
 * Model backups.
 *   GET  /api/backups                    the chain with its last test results, .env health, backups, restart state
 *   POST /api/backups { action, ... }    test | save-key | openrouter-start | openrouter-status | signin-start |
 *                                        signin-status | signin-answer | signin-cancel | open | restore |
 *                                        accept-env | restart
 * Secret values never appear in a response: keys are shown as maskSecret() (prefix + length).
 */

const deny = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });

async function running() {
  const threads = summaries().filter((r) => r.status === "running").map((r) => ({ thread_id: r.thread_id, title: r.title }));
  const gw = await hermes().status();
  return { threads, activeAgents: gw.active_agents ?? 0, gatewayUp: gw.running };
}

async function overview() {
  const chain = readChain();
  const status = readStatus();
  const env = readEnvText();
  const keyVars: Record<string, string> = {};
  for (const r of chain) if (r.info.envVar) keyVars[r.info.envVar] = r.info.format ?? ""; // "": generic checks only
  const signIns = readSignIns();
  const signInOf = (provider: string) => signIns[provider.toLowerCase()] ?? null;
  const keys = Object.keys(keyVars).map((name) => {
    const v = envValue(env, name);
    // An empty key is fine when Hermes holds a sign-in for every provider that reads it.
    const readers = [...new Set(chain.filter((r) => r.info.envVar === name).map((r) => r.provider))];
    const lines = readers.map((p) => signInLine(signInOf(p)));
    const signIn = lines.length && lines.every(Boolean) ? lines[0] : null;
    return { name, set: !!v, masked: v ? maskSecret(v) : null, fromProcess: !v && !!process.env[name], signIn };
  });
  const started = gatewayStartedAt();
  const guard = envGuard();
  const changedAt = Math.max(status.changed_at ?? 0, guard.writtenAt ?? 0);
  return {
    chain: chain.map((r) => ({
      index: r.index, role: r.role, provider: r.provider, model: r.model, base_url: r.base_url ?? null, id: r.id,
      info: r.info, result: status.rows[r.id] ?? null, signIn: signInOf(r.provider),
    })),
    lastTest: status.last_test ?? null,
    test: currentTest(),
    keys,
    problems: envProblems(env, keyVars),
    guard,
    backups: listEnvBackups(15),
    restart: {
      needed: !!(changedAt && started && changedAt > started),
      changedAt: changedAt || null,
      changed: status.changed ?? guard.written ?? null,
      gatewayStartedAt: started,
      tray: trayAlive(),
      job: currentJob(),
      ...(await running()),
    },
  };
}

export async function GET(req: NextRequest) {
  if (!validateToken(req)) return deny();
  try {
    return NextResponse.json(await overview());
  } catch (e) {
    return NextResponse.json({ error: `Couldn't read the backups: ${scrub((e as Error).message)}` }, { status: 500 });
  }
}

type Body = {
  action?: string; live?: boolean; only?: number[]; env?: string; value?: string; nonce?: string; provider?: string;
  id?: string; text?: string; url?: string; confirm?: boolean; force?: boolean; open?: boolean;
};

export async function POST(req: NextRequest) {
  if (!validateToken(req)) return deny();
  const b = (await req.json().catch(() => ({}))) as Body;
  const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });
  switch (b.action) {
    case "test": {
      const only = Array.isArray(b.only) ? b.only.filter((n) => Number.isInteger(n) && n >= 0 && n < 100) : null;
      return NextResponse.json({ ok: true, test: startTest(b.live !== false, only?.length ? only : null) });
    }
    case "save-key": {
      // Only a key some entry of the chain actually reads can be written from here.
      const row = readChain().find((r) => r.info.envVar === b.env && r.info.methods.includes("paste"));
      if (!row || !b.env) return bad("That setting isn't one the model chain uses.");
      const value = String(b.value ?? "");
      const shape = checkKey(value, row.info.format);
      if (!shape.ok) return bad(shape.error);
      const out = await writeEnvKey(b.env, value, `${row.provider}-key`);
      if (!out.ok) return bad(out.error, 409);
      markChanged(`${b.env} saved`);
      return NextResponse.json({ ok: true, masked: out.masked, backup: out.backup });
    }
    case "openrouter-start": {
      const origin = req.nextUrl.origin.replace("://localhost", "://127.0.0.1");
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return bad("Sign-in only works from the Dark Horse app on this computer.");
      const s = startOpenRouter(origin);
      const opened = b.open !== false && openInBrowser(s.url);
      return NextResponse.json({ ok: true, nonce: s.nonce, url: s.url, opened });
    }
    case "openrouter-status": {
      const s = b.nonce ? openRouterState(b.nonce) : null;
      return s ? NextResponse.json({ ok: true, state: s }) : bad("Unknown or expired sign-in.", 404);
    }
    case "signin-start": {
      const j = startSignIn(String(b.provider ?? ""));
      if ("refused" in j) return bad(j.refused, 409);
      return NextResponse.json({ ok: true, job: signInView(j) });
    }
    case "signin-status": {
      const j = getSignIn(String(b.id ?? ""));
      return j ? NextResponse.json({ ok: true, job: signInView(j) }) : bad("Unknown sign-in.", 404);
    }
    case "signin-answer": {
      const r = answerSignIn(String(b.id ?? ""), String(b.text ?? ""));
      return r.ok ? NextResponse.json({ ok: true }) : bad(r.error ?? "Couldn't send that.", 409);
    }
    case "signin-cancel":
      return NextResponse.json({ ok: cancelSignIn(String(b.id ?? "")) });
    case "open":
      return openInBrowser(String(b.url ?? "")) ? NextResponse.json({ ok: true }) : bad("That page can't be opened from here.");
    case "restore": {
      const r = await restoreEnvBackup(String(b.id ?? ""));
      if (!r.ok) return bad("error" in r ? r.error : "Restore failed.", 409);
      markChanged("settings restored");
      return NextResponse.json(r);
    }
    case "accept-env":
      acceptEnvNames();
      return NextResponse.json({ ok: true });
    case "restart": {
      if (b.confirm !== true) return bad("Restarting needs a confirmation.");
      if (!trayAlive()) return bad("The Dark Horse app isn't running, and it's what restarts Celeste. Open Dark Horse from the Start menu, then try again.", 503);
      if (jobRunning()) return bad("A restart or update is already running. Wait for it to finish.", 409);
      const r = await running();
      if ((r.threads.length || r.activeAgents) && b.force !== true) {
        return NextResponse.json({ ok: false, needsForce: true, ...r, error: "Threads are still working; restarting cuts them off." }, { status: 409 });
      }
      return NextResponse.json({ ok: true, id: requestJob("restart") });
    }
    default:
      return bad("Unknown action.");
  }
}
