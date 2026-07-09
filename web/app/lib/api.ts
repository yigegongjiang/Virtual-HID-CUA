// Client for the local `vhidio serve`. The dashboard reaches it at the literal
// loopback address (127.0.0.1, never "localhost") so the browser treats it as a
// local resource for Private Network Access.

import type { HealthReport, ReasoningEffort, RunEvent } from "./types";
import { DEFAULT_SERVER_URL } from "./storage";

function endpoint(serverUrl: string, path: string): string {
  const base = serverUrl.trim().replace(/\/+$/, "") || DEFAULT_SERVER_URL;
  return `${base}${path}`;
}

// GET /health — returns null if the server is unreachable (used by the probe).
export async function probeHealth(serverUrl: string, signal?: AbortSignal): Promise<HealthReport | null> {
  try {
    const res = await fetch(endpoint(serverUrl, "/health"), { signal });
    return res.ok ? ((await res.json()) as HealthReport) : null;
  } catch {
    return null;
  }
}

// Ask the server to gracefully stop the running loop. It closes out the pending
// computer_call and emits a final `done` (with responseId) on the still-open /run
// stream — so session context is preserved for the next message.
export async function requestStop(serverUrl: string): Promise<void> {
  try {
    await fetch(endpoint(serverUrl, "/stop"), { method: "POST" });
  } catch {
    /* server unreachable — nothing to stop */
  }
}

export interface RunBody {
  openaiKey: string;
  prompt: string;
  systemPrompt?: string; // base env briefing + user's local setup, concatenated
  previousResponseId?: string;
  reasoningEffort?: ReasoningEffort;
  maxSteps?: number; // loop cap; server clamps to its own MAX_STEPS_LIMIT
  settleMs?: number; // pause after each action before the screenshot; server clamps to MAX_SETTLE_MS
  debug?: boolean;
  sessionId?: string; // names the server-side debug log file
}

// POST /run and dispatch each SSE event to onEvent until the stream ends or the
// signal aborts. We use fetch + ReadableStream (not EventSource) because the
// request carries a JSON body. Throws on a non-200 (e.g. 409 busy) with the
// server's error message.
export async function runStream(
  serverUrl: string,
  body: RunBody,
  onEvent: (ev: RunEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(endpoint(serverUrl, "/run"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let message = `server error ${res.status}`;
    try {
      message = ((await res.json()) as { error?: string }).error ?? message;
    } catch {
      /* keep the status-code message */
    }
    throw new Error(message);
  }

  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const line = buf.slice(0, i).replace(/^data: /, "");
      buf = buf.slice(i + 2);
      if (line) onEvent(JSON.parse(line) as RunEvent);
    }
  }
}
