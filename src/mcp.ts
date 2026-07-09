// Minimal MCP server over stdio (JSON-RPC 2.0, newline-delimited).
//
// CRITICAL: stdout carries ONLY protocol messages. Every diagnostic goes to
// stderr, or it corrupts the stream. Tools mirror the CLI intent layer.

import * as actions from "./actions.ts";
import { HelperClient, withHelper } from "./ipc.ts";
import { parseButton } from "./protocol.ts";
import type { SetupConfig } from "./setup.ts";

const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

const TOOLS = [
  {
    name: "key_tap",
    title: "Tap keys",
    description: "Press and release keys (a chord). Key names: a-z, 0-9, enter, esc, tab, space, arrows (up/down/left/right), f1-f12, punctuation. Modifier names go in `modifiers` or inline in `keys`.",
    inputSchema: {
      type: "object",
      properties: {
        keys: { type: "array", items: { type: "string" }, description: "Key names, e.g. [\"a\"] or [\"cmd\",\"a\"]" },
        modifiers: { type: "array", items: { type: "string" }, description: "ctrl / shift / option / command" },
      },
      required: ["keys"],
    },
  },
  {
    name: "type_text",
    title: "Type text",
    description: "Type a string as keystrokes (US-ASCII). Set unicode=true to map via the current keyboard layout.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        unicode: { type: "boolean" },
      },
      required: ["text"],
    },
  },
  {
    name: "mouse_move",
    title: "Move the pointer",
    description: "Absolute move to (x,y) via positioning, or relative by rel:{dx,dy}. hardware=true uses real HID motion to the absolute target (pixel-accurate closed loop).",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number" },
        y: { type: "number" },
        rel: {
          type: "object",
          properties: { dx: { type: "number" }, dy: { type: "number" } },
          required: ["dx", "dy"],
        },
        hardware: { type: "boolean" },
      },
    },
  },
  {
    name: "mouse_click",
    title: "Click",
    description: "Click a mouse button at the current position.",
    inputSchema: {
      type: "object",
      properties: {
        button: { type: "string", description: "left / right / middle (default left)" },
        count: { type: "number", description: "click count (2 = double-click)" },
      },
    },
  },
  {
    name: "mouse_scroll",
    title: "Scroll",
    description: "Scroll the wheel. dy = vertical (positive up), dx = horizontal.",
    inputSchema: {
      type: "object",
      properties: { dy: { type: "number" }, dx: { type: "number" } },
      required: ["dy"],
    },
  },
  {
    name: "mouse_drag",
    title: "Drag",
    description: "Press at from{x,y}, move with the button held (real drag), release at to{x,y}. hardware=true for pixel-accurate landing.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] },
        to: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] },
        button: { type: "string", description: "left / right / middle (default left)" },
        hardware: { type: "boolean" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "screenshot",
    title: "Screenshot",
    description: "Capture the main display to the clipboard by injecting Cmd+Shift+Ctrl+3 (zero TCC permission). Returns a JSON array holding a single base64-encoded JPEG. Params: max_edge (longest edge px, default 1280), quality (JPEG 0-100, default 60).",
    inputSchema: {
      type: "object",
      properties: {
        max_edge: { type: "number", description: "longest edge in px (downscale only); default 1280" },
        quality: { type: "number", description: "JPEG quality 0-100; default 60" },
      },
    },
  },
  {
    name: "status",
    title: "Status",
    description: "Report helper reachability, KIRI readiness, display size, and capabilities.",
    inputSchema: { type: "object", properties: {} },
  },
];

function num(v: unknown, label: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${label} must be a number`);
  return v;
}
function str(v: unknown, label: string): string {
  if (typeof v !== "string") throw new Error(`${label} must be a string`);
  return v;
}
function strArray(v: unknown, label: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`${label} must be a string array`);
  return v as string[];
}
function textResult(text: string, isError = false): unknown {
  return { content: [{ type: "text", text }], isError };
}

async function callTool(name: string, a: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "key_tap": {
      const keys = strArray(a.keys, "keys");
      const mods = a.modifiers === undefined ? [] : strArray(a.modifiers, "modifiers");
      await withHelper((h) => actions.keyTap(h, keys, mods));
      return textResult(`tapped ${[...mods, ...keys].join("+")}`);
    }
    case "type_text": {
      const text = str(a.text, "text");
      await withHelper((h) => actions.typeText(h, text, { unicode: Boolean(a.unicode) }));
      return textResult(`typed ${[...text].length} characters`);
    }
    case "mouse_move": {
      if (a.rel !== undefined) {
        const rel = a.rel as { dx: unknown; dy: unknown };
        const dx = num(rel.dx, "rel.dx");
        const dy = num(rel.dy, "rel.dy");
        await withHelper((h) => actions.moveRel(h, dx, dy));
        return textResult(`moved rel ${dx},${dy}`);
      }
      const x = num(a.x, "x");
      const y = num(a.y, "y");
      if (a.hardware) {
        const p = await withHelper((h) => actions.moveAbsHardware(h, x, y));
        return textResult(`moved (hw) -> ${Math.round(p.x)},${Math.round(p.y)}`);
      }
      const p = actions.moveAbs(x, y);
      return textResult(`moved -> ${p.x},${p.y}`);
    }
    case "mouse_click": {
      const button = parseButton(typeof a.button === "string" ? a.button : undefined);
      const count = a.count === undefined ? 1 : Math.max(1, Math.round(num(a.count, "count")));
      await withHelper((h) => actions.click(h, button, count));
      return textResult(`clicked button ${button} x${count}`);
    }
    case "mouse_scroll": {
      const dy = num(a.dy, "dy");
      const dx = a.dx === undefined ? 0 : num(a.dx, "dx");
      await withHelper((h) => actions.scroll(h, dy, dx));
      return textResult(`scrolled v=${dy} h=${dx}`);
    }
    case "mouse_drag": {
      const from = a.from as { x: unknown; y: unknown };
      const to = a.to as { x: unknown; y: unknown };
      const x1 = num(from?.x, "from.x");
      const y1 = num(from?.y, "from.y");
      const x2 = num(to?.x, "to.x");
      const y2 = num(to?.y, "to.y");
      const button = parseButton(typeof a.button === "string" ? a.button : undefined);
      const hardware = Boolean(a.hardware);
      await withHelper((h) => actions.drag(h, x1, y1, x2, y2, { button, hardware }));
      return textResult(`dragged ${x1},${y1} -> ${x2},${y2}`);
    }
    case "screenshot": {
      const maxEdge = a.max_edge === undefined ? undefined : num(a.max_edge, "max_edge");
      const quality = a.quality === undefined ? undefined : num(a.quality, "quality");
      const shots = await withHelper((h) => actions.screenshot(h, { maxEdge, quality }));
      return textResult(JSON.stringify(shots));
    }
    case "status": {
      const rep = await actions.gatherStatus(() => HelperClient.connect());
      return textResult(JSON.stringify(rep));
    }
    default:
      throw new RpcError(-32602, `Unknown tool: ${name}`);
  }
}

export async function runMcpServer(cfg: SetupConfig): Promise<number> {
  const out = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");
  const logErr = (m: string) => process.stderr.write(`[vhidio-mcp] ${m}\n`);

  function negotiate(requested: unknown): string {
    return typeof requested === "string" && SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0]!;
  }

  async function dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    // Notifications (initialized, cancelled, ...) get no reply and aren't errors.
    if (method.startsWith("notifications/")) return undefined;
    switch (method) {
      case "initialize":
        return {
          protocolVersion: negotiate(params.protocolVersion),
          capabilities: { tools: {} },
          serverInfo: { name: cfg.name, version: cfg.version },
          instructions: "Synthesize hardware-level macOS keyboard/mouse input via KIRI. Run `vhidio doctor` if tools report 'not ready'.",
        };
      case "ping":
        return {};
      case "tools/list":
        return { tools: TOOLS };
      case "tools/call": {
        const name = str(params.name, "name");
        const args = (params.arguments as Record<string, unknown>) ?? {};
        try {
          return await callTool(name, args);
        } catch (e) {
          if (e instanceof RpcError) throw e;
          return textResult(e instanceof Error ? e.message : String(e), true);
        }
      }
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  async function handle(msg: JsonRpcMessage): Promise<void> {
    if (typeof msg.method !== "string") return; // a response/echo; ignore
    const isRequest = msg.id !== undefined && msg.id !== null;
    try {
      const result = await dispatch(msg.method, msg.params ?? {});
      if (isRequest) out({ jsonrpc: "2.0", id: msg.id, result });
    } catch (e) {
      if (!isRequest) {
        logErr(`error handling notification ${msg.method}: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      if (e instanceof RpcError) out({ jsonrpc: "2.0", id: msg.id, error: { code: e.code, message: e.message } });
      else out({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }

  logErr(`vhidio MCP server ${cfg.version} ready (stdio)`);

  const reader = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(line);
      } catch {
        logErr(`ignoring non-JSON line`);
        continue;
      }
      await handle(msg);
    }
  }
  return 0;
}
