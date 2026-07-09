// Shared shapes. Sessions/turns/steps persist in localStorage; screenshots (large
// base64) live in IndexedDB keyed by id (see storage.ts).

export interface HealthReport {
  version: string;
  display: { width: number; height: number } | null;
  helper: { reachable: boolean; status?: unknown };
  busy?: boolean;
}

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";

// One executed action, or one captured screenshot, in stream order.
export type Step =
  | { kind: "action"; action: CuAction; status: string; detail: string }
  | { kind: "screenshot"; shotId: string; width: number; height: number };

export type TurnStatus = "running" | "done" | "error" | "aborted";

// One user prompt and everything the loop did in response to it.
export interface Turn {
  id: string;
  prompt: string;
  steps: Step[];
  finalText?: string;
  status: TurnStatus;
  error?: string;
  logFile?: string; // server-side debug log path, when debug mode is on
}

// A conversation: turns sharing one OpenAI previous_response_id chain.
export interface Session {
  id: string;
  title: string;
  createdAt: number;
  responseId?: string; // latest response id — continues the chain on the next turn
  turns: Turn[];
}

// The subset of an OpenAI computer-use action we render.
export interface CuAction {
  type?: string;
  x?: number;
  y?: number;
  button?: string;
  text?: string;
  keys?: string[];
  scrollX?: number;
  scrollY?: number;
  path?: unknown;
}

// SSE events emitted by the server's /run endpoint.
export type RunEvent =
  | { type: "debug"; logFile: string }
  | { type: "action"; step: number; action: CuAction; status: string; detail: string }
  | { type: "screenshot"; step: number; image: string; width: number; height: number }
  | { type: "done"; responseId: string; text: string; stopped?: boolean }
  | { type: "error"; message: string }
  | { type: "aborted" };
