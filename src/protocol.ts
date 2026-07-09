// Shared definitions for the Bun frontend <-> root helper IPC, plus key/modifier
// encoding used by both the CLI and the MCP server.

// HID keyboard modifier bits. This layout is identical to the HID modifier byte
// and to the pqrs `modifier` enum the helper applies, so the frontend can send a
// raw mask the helper uses verbatim.
export const MODIFIERS = {
  ctrl: 0x01,
  shift: 0x02,
  option: 0x04,
  command: 0x08,
  rightCtrl: 0x10,
  rightShift: 0x20,
  rightOption: 0x40,
  rightCommand: 0x80,
} as const;

// User-facing modifier names accepted by `--mod` and the `key` command.
const MODIFIER_ALIASES: Record<string, number> = {
  ctrl: MODIFIERS.ctrl, control: MODIFIERS.ctrl, ctl: MODIFIERS.ctrl,
  shift: MODIFIERS.shift,
  opt: MODIFIERS.option, option: MODIFIERS.option, alt: MODIFIERS.option,
  cmd: MODIFIERS.command, command: MODIFIERS.command, meta: MODIFIERS.command, super: MODIFIERS.command, win: MODIFIERS.command,
  rctrl: MODIFIERS.rightCtrl, rshift: MODIFIERS.rightShift,
  ropt: MODIFIERS.rightOption, ralt: MODIFIERS.rightOption, rcmd: MODIFIERS.rightCommand,
};

// Non-throwing lookup so positional `key cmd a` can treat modifier names as
// modifiers and everything else as keys.
export function lookupModifier(name: string): number | undefined {
  return MODIFIER_ALIASES[name.trim().toLowerCase()];
}

export function parseModifiers(names: readonly string[]): number {
  let mask = 0;
  for (const raw of names) {
    const n = raw.trim().toLowerCase();
    if (!n) continue;
    const bit = MODIFIER_ALIASES[n];
    if (bit === undefined) throw new Error(`unknown modifier: "${raw}" (try ctrl/shift/option/command)`);
    mask |= bit;
  }
  return mask;
}

// Mouse button numbers (HID): 1=left/primary, 2=right/secondary, 3=middle.
export const BUTTONS: Record<string, number> = {
  left: 1, primary: 1, l: 1,
  right: 2, secondary: 2, r: 2,
  middle: 3, m: 3,
};

export function parseButton(name: string | undefined, dflt = 1): number {
  if (!name) return dflt;
  const n = name.trim().toLowerCase();
  if (BUTTONS[n] !== undefined) return BUTTONS[n];
  const num = Number(n);
  if (Number.isInteger(num) && num >= 1 && num <= 32) return num;
  throw new Error(`unknown mouse button: "${name}" (left/right/middle or 1..32)`);
}

export const DEFAULT_SOCKETS = {
  production: "/var/run/vhidio/helper.sock",
  dev: "/tmp/vhidio-helper.sock",
} as const;

// Sockets the frontend will try, in order. The helper listens on exactly one;
// dev runs override via $VHIDIO_HELPER_SOCKET.
export function helperSocketCandidates(): string[] {
  const out: string[] = [];
  const env = process.env.VHIDIO_HELPER_SOCKET;
  if (env) out.push(env);
  out.push(DEFAULT_SOCKETS.production, DEFAULT_SOCKETS.dev);
  return out;
}

export type HelperRequest =
  | { cmd: "status" }
  | { cmd: "reset" }
  | { cmd: "key_tap"; keys: number[]; modifiers: number }
  | { cmd: "key_down"; keys: number[]; modifiers: number }
  | { cmd: "key_up"; keys: number[]; modifiers: number }
  | { cmd: "key_seq"; taps: Array<{ keys: number[]; modifiers: number }> }
  | { cmd: "move_rel"; dx: number; dy: number }
  | { cmd: "button_down"; button: number }
  | { cmd: "button_up"; button: number }
  | { cmd: "click"; button: number; count: number }
  | { cmd: "scroll"; v: number; h: number }
  | { cmd: "drag_rel"; button: number; dx: number; dy: number };

export interface HelperResponse {
  id: number;
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

export interface HelperStatus extends HelperResponse {
  enabled: boolean;
  connected: boolean;
  driver_connected: boolean;
  driver_version_mismatched: boolean;
  keyboard_ready: boolean;
  pointing_ready: boolean;
  client_protocol_version: number;
  driver_version: number;
}
