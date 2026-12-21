/**
 * Hermes Agent runtime client.
 *
 * Targets the REAL api_server gateway platform endpoints discovered at:
 *   /home/amynporb/.hermes/hermes-agent/gateway/platforms/api_server.py
 *
 * Default port: 8642 (NOT 7421 — that was an incorrect assumption).
 * Override with HERMES_API_URL env var.
 *
 * Auth: Bearer token via HERMES_TOKEN env var. Optional for localhost
 * when api_server.key is not configured in Hermes config.yaml.
 *
 * IMPORTANT — Sessions: no HTTP endpoint exists in Hermes for listing sessions.
 * Read ~/.hermes/state.db directly via better-sqlite3 from Next.js API routes.
 * Use readSessionsFromDisk() and related disk helpers exported below.
 *
 * IMPORTANT — Enable api_server: the platform is OFF by default.
 * Add to systemd service or shell env before restarting hermes-gateway:
 *   API_SERVER_ENABLED=true
 *   API_SERVER_CORS_ORIGINS=http://localhost:18443
 */

import { getConfig } from "./config";
import { hermesHome, profileEnv } from "./hermes-profile";
import fs from "fs";
import path from "path";

// --------------------------------------------------------------------------
// Types
// --------------------------------------------------------------------------

export type HermesJob = {
  id: string;          // 12-char hex, e.g. "d0ba17389526"
  name: string;
  prompt: string;
  skills: string[];
  schedule: {
    kind: "cron" | "once";
    expr: string;
    display: string;
  };
  schedule_display: string;
  enabled: boolean;
  state: "scheduled" | "running" | "paused" | "completed" | "failed";
  next_run_at: string | null;   // ISO8601
  last_run_at: string | null;   // ISO8601
  last_status: "ok" | "error" | "silent" | null;
  last_error: string | null;
  deliver: "telegram" | "discord" | "local" | string;
  created_at: string;           // ISO8601
  origin?: {
    platform: string;
    chat_id: string;
    chat_name: string;
    thread_id: string | null;
  };
};

export type HermesCreateJobRequest = {
  name: string;
  schedule: string;     // cron expression, e.g. "0 4 * * *"
  prompt: string;
  deliver?: string;     // "local" | "telegram" | etc.
  skills?: string[];
  repeat?: number | null;
};

export type HermesStatus = {
  running: boolean;
  gateway_state?: string;
  platforms?: Record<
    string,
    {
      state: string;
      error_code?: string | null;
      error_message?: string | null;
      updated_at?: string;
    }
  >;
  active_agents?: number;
  pid?: number;
  updated_at?: string;
};

export type HermesSession = {
  id: string;           // e.g. "20260426_203309_a3971d90"
  source: string;       // "telegram" | "cli" | "api_server" | etc.
  title: string | null;
  started_at: number;   // Unix timestamp (float seconds)
  ended_at: number | null;
  message_count: number;
  preview?: string;     // First 60 chars of first user message
  last_active?: number; // Unix timestamp of last message
};

export type RunStartResponse = {
  run_id: string;
  status: "started";
};

/** One event of a run's stream. `seq` numbers it, so a reader that lost the stream can pick up after the last one it saw. */
export type RunEvent = RunEventBody & { seq?: number };
type RunEventBody =
  | {
      event: "message.delta";
      run_id: string;
      timestamp: number;
      delta: string;
    }
  | {
      event: "tool.started";
      run_id: string;
      timestamp: number;
      /** The call this event belongs to (newer Hermes). */
      tool_call_id?: string;
      /** Newer Hermes sends `tool`; older builds sent `tool_name`. */
      tool?: string;
      tool_name?: string;
      preview?: string;
    }
  | {
      event: "tool.completed";
      run_id: string;
      timestamp: number;
      /** The call this event belongs to (newer Hermes). */
      tool_call_id?: string;
      /** The call failed. */
      error?: boolean;
      /** Newer Hermes sends `tool`; older builds sent `tool_name`. */
      tool?: string;
      tool_name?: string;
      preview?: string;
    }
  | {
      event: "run.completed";
      run_id: string;
      timestamp: number;
      output: string;
      usage: {
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
      };
    }
  | {
      event: "run.failed";
      run_id: string;
      timestamp: number;
      error: string;
    }
  | {
      /** A flagged command is waiting for a yes/no (Hermes gives up after ~5 min). */
      event: "approval.request";
      run_id: string;
      timestamp: number;
      request_id?: string;
      command?: string;
      description?: string;
      choices?: string[];
    }
  | {
      event: "approval.responded" | "approval.settled";
      run_id: string;
      timestamp: number;
      choice?: string;
      request_id?: string;
    };

export type ApprovalChoice = "once" | "session" | "always" | "deny";

/** A run's state from GET /v1/runs/{id}; a finished run keeps its whole reply in `output` for an hour. */
export type RunInfo = {
  status?: "queued" | "running" | "completed" | "failed" | "cancelled" | string;
  output?: string;
  error?: string;
  turn_exit_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
};

/** How long a run's event stream may stay silent before it counts as dropped. */
const STREAM_IDLE_MS = 60_000;

/** Hermes doesn't know the run (it restarted, or forgot it): its events and status are gone. */
export class RunGoneError extends Error {
  constructor(runId: string) { super(`Run not found: ${runId}`); this.name = "RunGoneError"; }
}

// --------------------------------------------------------------------------
// HTTP Client
// --------------------------------------------------------------------------

class HermesClient {
  private baseUrl: string;
  private token: string | null;

  constructor() {
    const cfg = getConfig();
    // Hermes api_server default port is 8642 (NOT 7421)
    this.baseUrl = (cfg.hermes_api_url ?? "http://127.0.0.1:8642").replace(/\/$/, "");
    // The gateway rejects requests without its API_SERVER_KEY; fall back to the profile's own key.
    this.token = cfg.hermes_token ?? process.env.API_SERVER_KEY ?? profileEnv("API_SERVER_KEY");
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { "content-type": "application/json" };
    if (this.token) h["authorization"] = `Bearer ${this.token}`;
    return extra ? { ...h, ...extra } : h;
  }

  // ------------------------------------------------------------------------
  // Health / Status
  // GET /health/detailed — no auth required
  // Falls back to { running: false } on any connection error.
  // ------------------------------------------------------------------------

  async status(): Promise<HermesStatus> {
    try {
      const res = await fetch(`${this.baseUrl}/health/detailed`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return { running: false };
      const data = (await res.json()) as {
        status: string;
        gateway_state?: string;
        platforms?: Record<
          string,
          {
            state: string;
            error_code?: string | null;
            error_message?: string | null;
            updated_at?: string;
          }
        >;
        active_agents?: number;
        pid?: number;
        updated_at?: string;
      };
      return {
        running: data.status === "ok",
        gateway_state: data.gateway_state,
        platforms: data.platforms,
        active_agents: data.active_agents,
        pid: data.pid,
        updated_at: data.updated_at,
      };
    } catch {
      return { running: false };
    }
  }

  // ------------------------------------------------------------------------
  // Cron Jobs — GET /api/jobs, POST /api/jobs, etc.
  // ------------------------------------------------------------------------

  /** List all cron jobs. Returns [] on error or when api_server is offline. */
  async listJobs(includeDisabled = false): Promise<HermesJob[]> {
    try {
      const url = `${this.baseUrl}/api/jobs${includeDisabled ? "?include_disabled=true" : ""}`;
      const res = await fetch(url, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { jobs: HermesJob[] };
      return data.jobs ?? [];
    } catch {
      return [];
    }
  }

  /** Create a cron job. Throws on failure. */
  async createJob(req: HermesCreateJobRequest): Promise<HermesJob> {
    const res = await fetch(`${this.baseUrl}/api/jobs`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Failed to create job: ${res.status} ${body}`);
    }
    const data = (await res.json()) as { job: HermesJob };
    return data.job;
  }

  /**
   * Update a cron job.
   * Allowed fields: name, schedule, prompt, deliver, skills, skill, repeat, enabled.
   */
  async updateJob(
    jobId: string,
    patch: Partial<{
      name: string;
      schedule: string;
      prompt: string;
      deliver: string;
      skills: string[];
      repeat: number | null;
      enabled: boolean;
    }>,
  ): Promise<HermesJob> {
    const res = await fetch(`${this.baseUrl}/api/jobs/${jobId}`, {
      method: "PATCH",
      headers: this.headers(),
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Failed to update job: ${res.status} ${body}`);
    }
    const data = (await res.json()) as { job: HermesJob };
    return data.job;
  }

  /** Delete a cron job. */
  async deleteJob(jobId: string): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/jobs/${jobId}`, {
      method: "DELETE",
      headers: this.headers(),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Failed to delete job: ${res.status} ${body}`);
    }
  }

  /** Pause a cron job. */
  async pauseJob(jobId: string): Promise<HermesJob> {
    const res = await fetch(`${this.baseUrl}/api/jobs/${jobId}/pause`, {
      method: "POST",
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Failed to pause job: ${res.status}`);
    return ((await res.json()) as { job: HermesJob }).job;
  }

  /** Resume a paused cron job. */
  async resumeJob(jobId: string): Promise<HermesJob> {
    const res = await fetch(`${this.baseUrl}/api/jobs/${jobId}/resume`, {
      method: "POST",
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Failed to resume job: ${res.status}`);
    return ((await res.json()) as { job: HermesJob }).job;
  }

  /** Trigger immediate execution of a cron job. */
  async triggerJob(jobId: string): Promise<HermesJob> {
    const res = await fetch(`${this.baseUrl}/api/jobs/${jobId}/run`, {
      method: "POST",
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Failed to trigger job: ${res.status}`);
    return ((await res.json()) as { job: HermesJob }).job;
  }

  // ------------------------------------------------------------------------
  // Async Runs — POST /v1/runs + GET /v1/runs/{run_id}/events (SSE)
  // This is the correct way to execute a skill or run any agent prompt.
  // ------------------------------------------------------------------------

  /**
   * Start an async agent run. Returns immediately with run_id (HTTP 202).
   * Consume the structured event stream via runEvents(run_id).
   *
   * To invoke a skill, phrase the input as a natural-language prompt:
   *   "Run skill agentic-os/ceo/competitor-research with inputs: {\"company\": \"OpenAI\"}"
   */
  async startRun(options: {
    input: string;
    instructions?: string;
    sessionId?: string;
    previousResponseId?: string;
    conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>;
    /**
     * An image that goes with this message (a data:image/... URL), sent as a native
     * image part so a vision model sees the pixels. Used for the browser panel's screenshot.
     */
    image?: string;
    /** Multiple uploaded images forwarded into a chat. */
    images?: string[];
    model?: string;
    provider?: string;
  }): Promise<RunStartResponse> {
    const images = options.images?.length ? options.images : options.image ? [options.image] : [];
    const body: Record<string, unknown> = {
      input: images.length
        ? [{ role: "user", content: [{ type: "text", text: options.input }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] }]
        : options.input,
    };

    if (options.instructions) body.instructions = options.instructions;
    if (options.sessionId) body.session_id = options.sessionId;
    if (options.previousResponseId)
      body.previous_response_id = options.previousResponseId;
    if (options.conversationHistory?.length)
      body.conversation_history = options.conversationHistory;
    if (options.model) body.model = options.model;
    if (options.provider) body.provider = options.provider;

    const res = await fetch(`${this.baseUrl}/v1/runs`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Failed to start run: ${res.status} ${err}`);
    }
    return res.json() as Promise<RunStartResponse>;
  }

  /**
   * Consume SSE stream of agent lifecycle events for a run.
   * Closes automatically when the run completes or fails.
   *
   * Usage:
   *   const { run_id } = await hermes().startRun({ input: "..." });
   *   for await (const ev of hermes().runEvents(run_id)) {
   *     if (ev.event === "message.delta") process.stdout.write(ev.delta);
   *     if (ev.event === "run.completed") console.log("Final:", ev.output);
   *   }
   */
  async *runEvents(runId: string, afterSeq?: number): AsyncGenerator<RunEvent, void, void> {
    // Last-Event-ID: Hermes replays what came after it (it keeps a run's events for ~5 min).
    const resume: Record<string, string> = typeof afterSeq === "number" && afterSeq >= 0 ? { "last-event-id": String(afterSeq) } : {};
    const res = await fetch(`${this.baseUrl}/v1/runs/${runId}/events`, {
      headers: { ...this.headers(), accept: "text/event-stream", ...resume },
    });
    if (res.status === 404) throw new RunGoneError(runId);
    if (!res.ok || !res.body) {
      throw new Error(`Failed to connect to run events: ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    // Hermes writes a keepalive every 10 s, even while a tool runs: a minute of nothing means the link is dead.
    const idle = () => new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("terminated")), STREAM_IDLE_MS); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      while (true) {
        const { value, done } = await Promise.race([reader.read(), idle()]).finally(() => clearTimeout(timer));
        if (done) break;
        buf += decoder.decode(value, { stream: true });

        let boundary: number;
        while ((boundary = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, boundary);
          buf = buf.slice(boundary + 1);

          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === "[DONE]") continue;
          try {
            const parsed = JSON.parse(raw) as RunEvent;
            yield parsed;
            if (
              parsed.event === "run.completed" ||
              parsed.event === "run.failed"
            ) {
              return;
            }
          } catch {
            // SSE comment lines (": keepalive") are not JSON — skip silently
          }
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  /** Interrupt a running agent. */
  async stopRun(runId: string): Promise<void> {
    await fetch(`${this.baseUrl}/v1/runs/${runId}/stop`, {
      method: "POST",
      headers: this.headers(),
    });
  }

  /** Answer a run's pending approval (POST /v1/runs/{id}/approval). */
  async approveRun(runId: string, choice: ApprovalChoice, requestId?: string): Promise<{ resolved?: number }> {
    let body: Record<string, string | number> = { choice };
    if (requestId) body.request_id = requestId;
    // Newer Hermes (session authority) accepts exactly { request_id, execution_generation, choice }
    // and answers anything else with "invalid_params". The generation comes from the run's status.
    const run = await this.runStatus(runId);
    if (typeof run?.execution_generation === "number") {
      const approvals = (run.pending_controls ?? []).filter((p) => p.kind === "approval");
      const rid = (requestId && approvals.some((p) => p.prompt_id === requestId) ? requestId : undefined)
        ?? approvals[0]?.prompt_id ?? requestId;
      if (!rid) throw new Error("Nothing is waiting for approval anymore.");
      body = { request_id: rid, execution_generation: run.execution_generation, choice };
    }
    const r = await fetch(`${this.baseUrl}/v1/runs/${runId}/approval`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      throw new Error(approvalError(r.status, t));
    }
    return (await r.json()) as { resolved?: number };
  }

  /**
   * Where a run stands, for a reader whose stream broke. null: Hermes isn't answering right now.
   * Throws RunGoneError when Hermes answers but doesn't know the run.
   */
  async runInfo(runId: string): Promise<RunInfo | null> {
    let r: Response;
    try {
      r = await fetch(`${this.baseUrl}/v1/runs/${runId}`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
    } catch {
      return null;
    }
    if (r.status === 404) throw new RunGoneError(runId);
    if (!r.ok) return null;
    try { return (await r.json()) as RunInfo; } catch { return null; }
  }

  /** GET /v1/runs/{id}: status, plus (newer Hermes) execution_generation and pending prompts. */
  private async runStatus(runId: string): Promise<{
    status?: string; execution_generation?: number; pending_controls?: { kind?: string; prompt_id?: string }[];
  } | null> {
    try {
      const r = await fetch(`${this.baseUrl}/v1/runs/${runId}`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------------
  // OpenAI Chat Completions — POST /v1/chat/completions
  // Simpler one-shot alternative to the runs API.
  // ------------------------------------------------------------------------

  /**
   * Run a prompt against the Hermes agent, return the final text response.
   * Does not expose structured tool events — use startRun() + runEvents() for that.
   */
  async chat(
    userMessage: string,
    options?: {
      systemPrompt?: string;
      /** Session continuation — requires API key configured on Hermes side. */
      sessionId?: string;
      history?: Array<{ role: "user" | "assistant"; content: string }>;
    },
  ): Promise<string> {
    const messages: Array<{ role: string; content: string }> = [];
    if (options?.systemPrompt)
      messages.push({ role: "system", content: options.systemPrompt });
    if (options?.history) messages.push(...options.history);
    messages.push({ role: "user", content: userMessage });

    const extraHeaders: Record<string, string> = {};
    if (options?.sessionId && this.token) {
      extraHeaders["X-Hermes-Session-Id"] = options.sessionId;
    }

    // Stream, then join the deltas. A non-streamed reply sends no headers until the
    // whole agent turn ends, and Node's fetch gives up after 5 minutes without
    // headers, so long tool-heavy turns died with "fetch failed". Streaming gets
    // headers at once and Hermes sends a keepalive every ~10s while tools run.
    const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { ...this.headers(extraHeaders), accept: "text/event-stream" },
      body: JSON.stringify({ model: "hermes-agent", messages, stream: true }),
    });
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Chat failed: ${res.status} ${detail.slice(0, 500)}`.trim());
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let out = "";
    let streamError: string | null = null;
    const take = (block: string) => {
      // Named events (hermes.tool.progress) and ": keepalive" comments carry no reply text.
      if (/^event:/m.test(block)) return;
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        try {
          const chunk = JSON.parse(raw) as {
            choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
            error?: { message?: string } | string;
          };
          if (chunk.error) {
            streamError = typeof chunk.error === "string" ? chunk.error : chunk.error.message ?? JSON.stringify(chunk.error);
            continue;
          }
          const c = chunk.choices?.[0];
          out += c?.delta?.content ?? c?.message?.content ?? "";
        } catch {
          /* partial or non-JSON line: skip */
        }
      }
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          take(buf.slice(0, i));
          buf = buf.slice(i + 2);
        }
      }
      if (buf.trim()) take(buf);
    } finally {
      reader.cancel().catch(() => {});
    }
    if (streamError && !out.trim()) throw new Error(streamError);
    return out.trim();
  }

  // ------------------------------------------------------------------------
  // Models
  // ------------------------------------------------------------------------

  async listModels(): Promise<
    Array<{ id: string; object: string; owned_by: string }>
  > {
    try {
      const res = await fetch(`${this.baseUrl}/v1/models`, {
        headers: this.headers(),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        data: Array<{ id: string; object: string; owned_by: string }>;
      };
      return data.data ?? [];
    } catch {
      return [];
    }
  }
}

// --------------------------------------------------------------------------
// Singleton
// --------------------------------------------------------------------------

let _cached: HermesClient | null = null;

export function hermes(): HermesClient {
  if (!_cached) _cached = new HermesClient();
  return _cached;
}

// --------------------------------------------------------------------------
// Disk helpers — use in Next.js API routes (server-side only)
// These are zero-latency fallbacks that work even when api_server is offline.
// --------------------------------------------------------------------------

// The Console's Hermes profile (e.g. <root>/profiles/jarvis), not just the install root: jobs, sessions and
// gateway state live per profile. Resolved per call so a profile switch doesn't need a restart.
const home = () => hermesHome();
const STATE_DB_PATH = () => path.join(home(), "state.db");
const CRON_JOBS_PATH = () => path.join(home(), "cron", "jobs.json");
const GATEWAY_STATE_PATH = () => path.join(home(), "gateway_state.json");

/**
 * Read recent sessions directly from ~/.hermes/state.db (SQLite, WAL mode).
 * Server-side only. Requires better-sqlite3:
 *   npm install better-sqlite3 @types/better-sqlite3
 *
 * No HTTP endpoint exists in Hermes for listing sessions — this is the
 * canonical approach.
 */
export async function readSessionsFromDisk(
  limit = 20,
  source?: string,
): Promise<HermesSession[]> {
  try {
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(STATE_DB_PATH(), {
      readonly: true,
      fileMustExist: true,
    });
    db.pragma("journal_mode = WAL");

    let query = `
      SELECT
        s.id, s.source, s.title, s.started_at, s.ended_at, s.message_count,
        COALESCE(
          (SELECT SUBSTR(REPLACE(m.content, X'0A', ' '), 1, 63)
           FROM messages m
           WHERE m.session_id = s.id AND m.role = 'user' AND m.content IS NOT NULL
           ORDER BY m.timestamp, m.id LIMIT 1),
          ''
        ) AS preview,
        COALESCE(
          (SELECT MAX(m2.timestamp) FROM messages m2 WHERE m2.session_id = s.id),
          s.started_at
        ) AS last_active
      FROM sessions s
      WHERE s.parent_session_id IS NULL
    `;
    const params: (string | number)[] = [];
    if (source) {
      query += " AND s.source = ?";
      params.push(source);
    }
    query += " ORDER BY s.started_at DESC LIMIT ?";
    params.push(limit);

    const rows = db.prepare(query).all(...params) as HermesSession[];
    db.close();
    return rows;
  } catch (err) {
    console.warn("[hermes] readSessionsFromDisk failed:", err);
    return [];
  }
}

/**
 * Read cron jobs from ~/.hermes/cron/jobs.json.
 * Use as fallback when api_server is not running, or in SSG/ISR contexts.
 * Returns [] if the file is missing or malformed.
 */
export function readJobsFromDisk(): HermesJob[] {
  try {
    const raw = fs.readFileSync(CRON_JOBS_PATH(), "utf8");
    const parsed = JSON.parse(raw) as { jobs: HermesJob[] };
    return parsed.jobs ?? [];
  } catch {
    return [];
  }
}

/**
 * Read gateway runtime state from ~/.hermes/gateway_state.json.
 * Always available — written by the gateway process, no HTTP needed.
 * Returns { running: false } if the file is missing (gateway never started).
 */
export function readGatewayStateFromDisk(): HermesStatus {
  try {
    const raw = fs.readFileSync(GATEWAY_STATE_PATH(), "utf8");
    const parsed = JSON.parse(raw) as {
      gateway_state: string;
      platforms: Record<
        string,
        { state: string; error_code?: string | null; error_message?: string | null; updated_at?: string }
      >;
      active_agents: number;
      pid: number;
      updated_at: string;
    };
    return {
      running: parsed.gateway_state === "running",
      gateway_state: parsed.gateway_state,
      platforms: parsed.platforms,
      active_agents: parsed.active_agents,
      pid: parsed.pid,
      updated_at: parsed.updated_at,
    };
  } catch {
    return { running: false };
  }
}

/** A failed approval answer, in plain words (the raw Hermes reply stays at the end for support). */
function approvalError(status: number, body: string): string {
  const code = /"code"\s*:\s*"([\w-]+)"/.exec(body)?.[1] ?? /"message"\s*:\s*"([\w-]+)"/.exec(body)?.[1] ?? "";
  const plain: Record<string, string> = {
    approval_not_pending: "That request already ended (answered, or timed out after 5 minutes).",
    approval_not_active: "That request already ended (answered, or timed out after 5 minutes).",
    stale_generation: "That request belonged to an earlier step and already ended.",
    not_found: "That run already finished.",
    invalid_params: "Hermes didn't accept the answer's format.",
  };
  return plain[code] ? `${plain[code]} (${status} ${code})` : `Approval failed: ${status} ${body.slice(0, 300)}`.trim();
}
