// Local HTTP server that runs the OpenAI computer-use agent loop on this machine.
//
// The remote dashboard (Cloudflare-hosted, HTTPS) reaches this server directly at
// `http://127.0.0.1:8765` — loopback is exempt from mixed-content blocking, so no
// TLS is needed (a self-signed cert would only trigger browser warnings). The
// browser's Private Network Access preflight is answered below.
//
// The loop runs IN-PROCESS: it calls `executeAction`/`screenshot` from the shared
// adapter directly (not by spawning `vhidio cua`), holding one helper connection
// for the whole run. The server itself is stateless between requests — session
// continuity is a pure client concern, carried by OpenAI's `previous_response_id`.
//
// Verified against the live API (gpt-5.5, 2026-06): a `computer_call` carries an
// `actions` array; each turn we execute them, capture the resulting screenshot,
// and reply with one `computer_call_output` per call. The loop ends when a
// response has no `computer_call` (only an assistant message).

import { timingSafeEqual } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import * as actions from "./actions.ts";
import * as cg from "./cg.ts";
import * as cua from "./computer-use.ts";
import { HelperClient } from "./ipc.ts";
import type { SetupConfig } from "./setup.ts";

const DEFAULT_PORT = 8765;
const DEFAULT_MAX_STEPS = 50;
const MAX_STEPS_LIMIT = 200;
const OPENAI_URL = "https://api.openai.com/v1/responses";
const DEFAULT_MODEL = "gpt-5.5";
const DEFAULT_REASONING_EFFORT = "high";
const REASONING_EFFORTS = new Set(["none", "low", "medium", "high", "xhigh"]);

// --- CORS / Private Network Access ------------------------------------------

function preflight(req: Request): Response {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
  };
  if (req.headers.get("access-control-request-private-network") === "true") {
    headers["Access-Control-Allow-Private-Network"] = "true";
  }
  return new Response(null, { status: 204, headers });
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// --- OpenAI response shapes (only the fields we read) -----------------------

interface OutputItem {
  type: string;
  call_id?: string;
  actions?: unknown[];
  pending_safety_checks?: unknown[];
  content?: Array<{ type: string; text?: string }>;
}
interface OpenAiResponse {
  id: string;
  output?: OutputItem[];
  error?: { message?: string } | null;
}
type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";

// Settle applied AFTER every state-changing action — both between actions the
// model batched into one computer_call AND, crucially, before the screenshot we
// feed back. macOS UI is not instantaneous (focus handoff, window/menu animation,
// view re-render), so capturing the instant an action returns yields a
// transitional/stale frame and the model then reasons off the wrong image. This
// fixed settle covers the fast common case (focus/animation, ~hundreds of ms);
// genuinely slow loads (network fetch, heavy navigation) exceed any fixed value
// and are the model's job to absorb via a `wait` after it sees a loading frame.
// Invisible against a loop step that already takes seconds. Tunable per-run via
// the /run `settleMs` (0 disables); clamped to MAX_SETTLE_MS.
const DEFAULT_SETTLE_MS = 300;
const MAX_SETTLE_MS = 5000;

function isReasoningEffort(v: unknown): v is ReasoningEffort {
  return typeof v === "string" && REASONING_EFFORTS.has(v);
}

async function callOpenAI(
  key: string,
  model: string,
  reasoningEffort: ReasoningEffort,
  input: unknown,
  previousResponseId: string | undefined,
  signal: AbortSignal,
  instructions?: string,
  toolChoice?: "none",
): Promise<OpenAiResponse> {
  const res = await fetch(OPENAI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    signal,
    body: JSON.stringify({
      model,
      reasoning: { effort: reasoningEffort },
      // System prompt (environment briefing + the user's local setup). Verified
      // against the live API: `instructions` is NOT carried over via
      // previous_response_id, so every turn — including the close-out below — must
      // resend it, or the model loses this context from step 2 onward.
      ...(instructions ? { instructions } : {}),
      tools: [{ type: "computer" }],
      // One physical cursor/keyboard: never let the model batch parallel calls.
      parallel_tool_calls: false,
      // `none` forbids new tool calls — used to close out a dangling computer_call
      // on graceful stop so the response is clean (chainable by the next message).
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
      // Screenshots accumulate server-side across the chain; let the API trim old
      // turns instead of failing on context length.
      truncation: "auto",
      input,
      ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
    }),
  });
  const body = (await res.json()) as OpenAiResponse;
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${body?.error?.message ?? JSON.stringify(body)}`);
  return body;
}

function finalText(resp: OpenAiResponse): string {
  return (resp.output ?? [])
    .filter((o) => o.type === "message")
    .flatMap((m) => (m.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text ?? ""))
    .join("\n")
    .trim();
}

function displayOrNull(): { width: number; height: number } | null {
  try {
    return cg.mainDisplaySize();
  } catch {
    return null;
  }
}

function optionalPositiveInt(v: unknown, dflt: number, label: string): number {
  if (v === undefined) return dflt;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 1) {
    throw new Error(`${label} must be a positive number`);
  }
  return Math.min(MAX_STEPS_LIMIT, Math.floor(v));
}

// settleMs differs from maxSteps: 0 is valid (disables the settle), so it has its
// own non-negative validator rather than optionalPositiveInt.
function optionalSettleMs(v: unknown): number {
  if (v === undefined) return DEFAULT_SETTLE_MS;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
    throw new Error("settleMs must be a non-negative number");
  }
  return Math.min(MAX_SETTLE_MS, Math.floor(v));
}

// Intrinsic pixel size of a base64 JPEG, read from its SOF marker. The model
// reasons in the screenshot's own pixels, so this drives coordinate mapping back
// to CoreGraphics display coordinates (see ExecuteOptions.sourceWidth).
function jpegSize(b64: string): { w: number; h: number } {
  const buf = Buffer.from(b64, "base64");
  let i = 2; // skip SOI (FF D8)
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1]!;
    // SOF0..SOF15 carry the frame size, except DHT(C4)/JPG(C8)/DAC(CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: (buf[i + 5]! << 8) | buf[i + 6]!, w: (buf[i + 7]! << 8) | buf[i + 8]! };
    }
    i += 2 + ((buf[i + 2]! << 8) | buf[i + 3]!);
  }
  throw new Error("could not read JPEG dimensions");
}

// --- debug logging ----------------------------------------------------------

// When the dashboard enables debug, every LLM round-trip and action is appended
// to ~/.vhidio/logs/serve-<sessionId>.log — one timestamped line each, detailed
// enough to reconstruct a run after the fact. Screenshots are logged by size
// only, never the base64 (too large). The OpenAI key lives in the request
// *header*, never in any object we log, so it cannot leak here.
const LOG_DIR = join(homedir(), ".vhidio", "logs");

// Replace any base64 image data URL (in logged request inputs) with a tag.
function redactImages(v: unknown): unknown {
  if (typeof v === "string") return v.startsWith("data:image") ? `<image ${v.length} b64 chars>` : v;
  if (Array.isArray(v)) return v.map(redactImages);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = redactImages(val);
    return out;
  }
  return v;
}

class DebugLog {
  readonly file: string;
  private chain: Promise<void> = Promise.resolve();
  constructor(sessionId: string) {
    // Sanitize: the id comes from the (unauthenticated) client — keep it inside LOG_DIR.
    const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "session";
    this.file = join(LOG_DIR, `serve-${safe}.log`);
  }
  async init(): Promise<void> {
    await mkdir(LOG_DIR, { recursive: true });
  }
  // Serialized append (fire-and-forget per call; await flush() to drain).
  write(kind: string, data: unknown): void {
    const line = `${new Date().toISOString()} ${kind} ${JSON.stringify(redactImages(data))}\n`;
    this.chain = this.chain.then(() => appendFile(this.file, line)).catch(() => {});
  }
  flush(): Promise<void> {
    return this.chain;
  }
}

// --- the loop ---------------------------------------------------------------

type Emit = (event: Record<string, unknown>) => void;
type Log = (kind: string, data: unknown) => void;

interface LoopArgs {
  key: string;
  prompt: string;
  systemPrompt?: string;
  previousResponseId?: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  maxSteps: number;
  settleMs: number;
  signal: AbortSignal;
  emit: Emit;
  log?: Log;
}

// Run one user turn to completion: drive OpenAI <-> hardware until the model
// stops requesting actions (or we hit the step cap / the client disconnects).
async function runLoop(a: LoopArgs): Promise<void> {
  const h = await HelperClient.connect();
  try {
    let previousResponseId = a.previousResponseId;
    let input: unknown = a.prompt; // first turn is the plain task; later turns are outputs
    // Pixel size of the screenshot the model most recently saw — the space its
    // coordinates live in. Undefined on turn 1, where the model only asks for a
    // screenshot (no coordinates), so 1:1 is safe.
    let seen: { w: number; h: number } | undefined;

    for (let step = 1; step <= a.maxSteps; step++) {
      if (a.signal.aborted) return; // hard disconnect: client gone, nothing to deliver

      // Graceful stop (POST /stop): the model's last computer_call is unanswered,
      // and the API rejects a new message chained onto a dangling call. So answer
      // it (the pending screenshot) with tool_choice:none — a clean response the
      // NEXT message can chain onto, preserving session context across the stop.
      if (stopRequested) {
        if (previousResponseId && Array.isArray(input)) {
          a.log?.("stop.closeout", { previousResponseId });
          const resp = await callOpenAI(a.key, a.model, a.reasoningEffort, input, previousResponseId, a.signal, a.systemPrompt, "none");
          const text = finalText(resp) || "(stopped)";
          a.log?.("done", { responseId: resp.id, text, stopped: true });
          a.emit({ type: "done", responseId: resp.id, text, stopped: true });
        } else {
          a.emit({ type: "done", responseId: previousResponseId ?? "", text: "(stopped)", stopped: true });
        }
        return;
      }

      a.log?.("openai.request", { step, model: a.model, reasoningEffort: a.reasoningEffort, previousResponseId: previousResponseId ?? null, input });
      const resp = await callOpenAI(a.key, a.model, a.reasoningEffort, input, previousResponseId, a.signal, a.systemPrompt);
      previousResponseId = resp.id;
      a.log?.("openai.response", { step, id: resp.id, output: resp.output });
      const calls = (resp.output ?? []).filter((o) => o.type === "computer_call");
      if (calls.some((call) => call.pending_safety_checks?.length)) {
        a.emit({ type: "error", message: "Stopped before taking action because the model requested a safety review." });
        return;
      }

      if (calls.length === 0) {
        const text = finalText(resp);
        a.log?.("done", { responseId: resp.id, text });
        a.emit({ type: "done", responseId: resp.id, text });
        return;
      }

      // Answer EVERY computer_call (parallel_tool_calls:false keeps this to one,
      // but an unanswered call_id would error the next turn).
      const outputs: unknown[] = [];
      for (const call of calls) {
        // The model often batches several actions into one computer_call, run
        // back-to-back with NO screenshot between them — so it's blind to the
        // intermediate state and can't insert its own `wait`. We settle AFTER each
        // executed action: this lets a batched action's effect land before the next
        // one fires (e.g. `cmd+space` → `type` would otherwise drop the first char),
        // and the LAST action's settle runs right before the screenshot below, so
        // the model sees a stable frame instead of a mid-animation/stale one.
        for (const raw of call.actions ?? []) {
          if (a.signal.aborted) return;
          // A `screenshot` action is satisfied by the output screenshot below —
          // executing it too would just double-capture (each capture is seconds).
          if ((raw as { type?: string })?.type === "screenshot") continue;
          try {
            const res = await cua.executeAction(h, cua.parseAction(raw), seen ? { sourceWidth: seen.w, sourceHeight: seen.h } : {});
            a.log?.("action", { step, action: raw, status: res.status, detail: res.detail });
            a.emit({ type: "action", step, action: raw, status: res.status, detail: res.detail });
          } catch (e) {
            const detail = e instanceof Error ? e.message : String(e);
            a.log?.("action", { step, action: raw, status: "error", detail });
            a.emit({ type: "action", step, action: raw, status: "error", detail });
          }
          // Let the UI settle before the next batched action / the screenshot. A
          // `wait` already slept its own duration, so don't double-wait.
          if (a.settleMs > 0 && (raw as { type?: string })?.type !== "wait") await Bun.sleep(a.settleMs);
        }

        // Single-display contract: feed the model `first` (= main display).
        // `screenshot()` retries once internally (reset + re-inject) and throws
        // a self-diagnosing error on a persistent failure; nothing to wrap here.
        const image = (await actions.screenshot(h, {}))[0]!;
        seen = jpegSize(image);
        a.log?.("screenshot", { step, width: seen.w, height: seen.h, bytes: Math.floor((image.length * 3) / 4) });
        a.emit({ type: "screenshot", step, image, width: seen.w, height: seen.h });

        outputs.push({
          type: "computer_call_output",
          call_id: call.call_id,
          output: { type: "computer_screenshot", image_url: `data:image/jpeg;base64,${image}`, detail: "original" },
        });
      }
      input = outputs;
    }
    a.log?.("stopped", { maxSteps: a.maxSteps });
    a.emit({ type: "done", responseId: previousResponseId, text: `(stopped after ${a.maxSteps} steps)` });
  } finally {
    h.close();
  }
}

// --- HTTP surface -----------------------------------------------------------

let busy = false; // one physical machine -> at most one loop at a time
let stopRequested = false; // set by POST /stop; the running loop closes out gracefully

async function handleRun(req: Request): Promise<Response> {
  if (busy) return json({ error: "a loop is already running" }, 409);

  let body: {
    openaiKey?: unknown;
    prompt?: unknown;
    systemPrompt?: unknown;
    previousResponseId?: unknown;
    model?: unknown;
    reasoningEffort?: unknown;
    maxSteps?: unknown;
    settleMs?: unknown;
    debug?: unknown;
    sessionId?: unknown;
  };
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected object");
    body = parsed as typeof body;
  } catch {
    return json({ error: "invalid JSON body" }, 400);
  }
  const key = typeof body.openaiKey === "string" ? body.openaiKey : "";
  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  if (!key) return json({ error: "openaiKey is required" }, 400);
  if (!prompt) return json({ error: "prompt is required" }, 400);

  // Optional system prompt: the dashboard sends the base env briefing + the
  // user's appended local setup, already concatenated. Empty/blank -> omit.
  const systemPrompt = typeof body.systemPrompt === "string" && body.systemPrompt.trim() ? body.systemPrompt : undefined;
  const previousResponseId = typeof body.previousResponseId === "string" ? body.previousResponseId : undefined;
  const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : DEFAULT_MODEL;
  if (body.reasoningEffort !== undefined && !isReasoningEffort(body.reasoningEffort)) return json({ error: "invalid reasoningEffort" }, 400);
  const reasoningEffort = isReasoningEffort(body.reasoningEffort) ? body.reasoningEffort : DEFAULT_REASONING_EFFORT;
  let maxSteps: number;
  try {
    maxSteps = optionalPositiveInt(body.maxSteps, DEFAULT_MAX_STEPS, "maxSteps");
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
  let settleMs: number;
  try {
    settleMs = optionalSettleMs(body.settleMs);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
  const debug = body.debug === true;
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "session";

  if (busy) return json({ error: "a loop is already running" }, 409);
  stopRequested = false; // fresh run
  busy = true;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit: Emit = (event) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          /* stream already closed by the client */
        }
      };

      let dlog: DebugLog | null = null;
      if (debug) {
        dlog = new DebugLog(sessionId);
        try {
          await dlog.init();
          dlog.write("run.start", { sessionId, model, reasoningEffort, maxSteps, settleMs, prompt, systemPrompt: systemPrompt ?? null, previousResponseId: previousResponseId ?? null });
          console.log(`[serve]   debug log -> ${dlog.file}`);
          emit({ type: "debug", logFile: dlog.file });
        } catch {
          dlog = null; // logging is best-effort; never block a run
        }
      }

      try {
        await runLoop({
          key,
          prompt,
          systemPrompt,
          previousResponseId,
          model,
          reasoningEffort,
          maxSteps,
          settleMs,
          signal: req.signal,
          emit,
          log: dlog ? (kind, data) => dlog!.write(kind, data) : undefined,
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        dlog?.write("error", { message });
        if (!req.signal.aborted) emit({ type: "error", message });
      } finally {
        await dlog?.flush();
        busy = false;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      // req.signal also fires; keep `busy` true until runLoop unwinds and closes
      // the helper, otherwise a second loop can start on the same physical HID.
    },
  });

  console.log(`[serve] run (prompt ${prompt.length} chars, ${model}/${reasoningEffort}${previousResponseId ? ", continued" : ""}${debug ? ", debug" : ""})`);
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
  });
}

async function handleHealth(cfg: SetupConfig): Promise<Response> {
  if (busy) {
    return json(
      {
        version: cfg.version,
        display: displayOrNull(),
        helper: { reachable: true, status: null },
        busy: true,
      },
    );
  }
  const report = await actions.gatherStatus(() => HelperClient.connect());
  return json(
    {
      version: cfg.version,
      display: report.display,
      helper: { reachable: report.helper.reachable, status: report.helper.status ?? null },
      busy: false,
    },
  );
}

export function createServerFetch(cfg: SetupConfig, token: string, dashboardOrigin?: string) {
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
    throw new Error("Set VHIDIO_SERVER_TOKEN to a 32–256 character URL-safe secret");
  }
  if (dashboardOrigin !== undefined) {
    const origin = new URL(dashboardOrigin);
    const localHttp = origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
    if (origin.origin !== dashboardOrigin || (origin.protocol !== "https:" && !localHttp)) {
      throw new Error("--origin must be an HTTPS origin or an HTTP loopback origin, without a trailing slash");
    }
  }
  const expected = Buffer.from(`Bearer ${token}`);
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.hostname !== "127.0.0.1") return json({ error: "loopback host required" }, 403);
    const origin = req.headers.get("origin");
    if (origin !== null && origin !== dashboardOrigin) return json({ error: "dashboard origin denied" }, 403);

    let response: Response;
    if (req.method === "OPTIONS" && origin !== null) {
      response = preflight(req);
    } else {
      const actual = Buffer.from(req.headers.get("authorization") ?? "");
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        response = json({ error: "invalid server token" }, 401);
        response.headers.set("WWW-Authenticate", "Bearer");
      } else if (req.method === "GET" && url.pathname === "/health") {
        response = await handleHealth(cfg);
      } else if (req.method === "POST" && url.pathname === "/run") {
        response = await handleRun(req);
      } else if (req.method === "POST" && url.pathname === "/stop") {
        stopRequested = true;
        response = json({ ok: true, stopping: busy });
      } else {
        response = json({ error: "not found" }, 404);
      }
    }
    response.headers.set("Vary", "Origin");
    if (origin !== null) response.headers.set("Access-Control-Allow-Origin", origin);
    return response;
  };
}

export function runServer(cfg: SetupConfig, opts: { port?: number; origin?: string } = {}): Promise<number> {
  const port = opts.port ?? DEFAULT_PORT;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0,
    maxRequestBodySize: 1024 * 1024,
    fetch: createServerFetch(cfg, process.env.VHIDIO_SERVER_TOKEN ?? "", opts.origin),
  });
  console.log(`[serve] ${cfg.name} ${cfg.version} listening on ${server.url}`);
  return new Promise<number>(() => {}); // Ctrl-C to stop
}
