// Resolve key names and ASCII text to HID usage codes + modifier masks.
//
// Values are from the USB HID Usage Tables, Keyboard/Keypad page (0x07),
// cross-checked against pqrs/hid/usage.hpp. Text mapping assumes the US layout
// (v1 scope); layout-aware Unicode is a phase-2 addition (see actions.ts).

import { MODIFIERS } from "./protocol.ts";

export const KEY_USAGE: Record<string, number> = {
  a: 0x04, b: 0x05, c: 0x06, d: 0x07, e: 0x08, f: 0x09, g: 0x0a, h: 0x0b, i: 0x0c,
  j: 0x0d, k: 0x0e, l: 0x0f, m: 0x10, n: 0x11, o: 0x12, p: 0x13, q: 0x14, r: 0x15,
  s: 0x16, t: 0x17, u: 0x18, v: 0x19, w: 0x1a, x: 0x1b, y: 0x1c, z: 0x1d,
  "1": 0x1e, "2": 0x1f, "3": 0x20, "4": 0x21, "5": 0x22,
  "6": 0x23, "7": 0x24, "8": 0x25, "9": 0x26, "0": 0x27,
  enter: 0x28, return: 0x28, esc: 0x29, escape: 0x29,
  backspace: 0x2a, delete: 0x2a, tab: 0x2b, space: 0x2c, spacebar: 0x2c,
  minus: 0x2d, "-": 0x2d, equal: 0x2e, equals: 0x2e, "=": 0x2e,
  leftbracket: 0x2f, "[": 0x2f, rightbracket: 0x30, "]": 0x30, backslash: 0x31, "\\": 0x31,
  semicolon: 0x33, ";": 0x33, quote: 0x34, "'": 0x34, grave: 0x35, backtick: 0x35, "`": 0x35,
  comma: 0x36, ",": 0x36, period: 0x37, ".": 0x37, slash: 0x38, "/": 0x38,
  capslock: 0x39,
  f1: 0x3a, f2: 0x3b, f3: 0x3c, f4: 0x3d, f5: 0x3e, f6: 0x3f,
  f7: 0x40, f8: 0x41, f9: 0x42, f10: 0x43, f11: 0x44, f12: 0x45,
  home: 0x4a, pageup: 0x4b, pgup: 0x4b, forwarddelete: 0x4c, end: 0x4d, pagedown: 0x4e, pgdn: 0x4e,
  right: 0x4f, rightarrow: 0x4f, left: 0x50, leftarrow: 0x50,
  down: 0x51, downarrow: 0x51, up: 0x52, uparrow: 0x52,
};

export interface ResolvedKey {
  usage: number;
  modifiers: number;
}

// Non-throwing usage lookup for a named key. Callers that have their own
// fallback (e.g. the computer-use key normalizer) use this instead of catching.
export function lookupKeyUsage(name: string): number | undefined {
  return KEY_USAGE[name.trim().toLowerCase()];
}

// Resolve a named key (e.g. "a", "enter", "up", "f5", "/"). Throws if unknown.
export function resolveKeyName(name: string): ResolvedKey {
  const usage = lookupKeyUsage(name);
  if (usage === undefined) throw new Error(`unknown key: "${name}"`);
  return { usage, modifiers: 0 };
}

// US-layout shifted symbols -> base key name in KEY_USAGE.
const SHIFTED: Record<string, string> = {
  "!": "1", "@": "2", "#": "3", $: "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
  _: "minus", "+": "equal", "{": "[", "}": "]", "|": "\\", ":": "semicolon",
  '"': "quote", "~": "grave", "<": "comma", ">": "period", "?": "slash",
};

// Resolve one character to a tap. Returns null for characters not on the US
// layout (the caller decides: error in v1, or fall back to layout-aware path).
export function resolveChar(ch: string): ResolvedKey | null {
  if (ch.length !== 1) return null;
  if (ch >= "a" && ch <= "z") return { usage: KEY_USAGE[ch]!, modifiers: 0 };
  if (ch >= "A" && ch <= "Z") return { usage: KEY_USAGE[ch.toLowerCase()]!, modifiers: MODIFIERS.shift };
  if (ch === "\n" || ch === "\r") return { usage: KEY_USAGE.enter!, modifiers: 0 };
  if (ch === "\t") return { usage: KEY_USAGE.tab!, modifiers: 0 };
  if (ch === " ") return { usage: KEY_USAGE.space!, modifiers: 0 };
  if (KEY_USAGE[ch] !== undefined) return { usage: KEY_USAGE[ch]!, modifiers: 0 };
  const base = SHIFTED[ch];
  if (base !== undefined && KEY_USAGE[base] !== undefined) {
    return { usage: KEY_USAGE[base]!, modifiers: MODIFIERS.shift };
  }
  return null;
}
