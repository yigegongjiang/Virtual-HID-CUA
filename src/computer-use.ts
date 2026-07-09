// Adapter that lands OpenAI "computer use" actions on real hardware.
//
// The Responses API `computer_use_preview` tool returns, each turn, one action
// describing the next input to perform (the model only ever sees screenshots).
// This module is the handoff surface: `parseAction` validates one such action,
// `executeAction` performs it via the shared intent layer (which drives the root
// helper over IPC). The `screenshot` action is fulfilled here too — by injecting
// Cmd+Shift+Ctrl+3 (see screenshot.ts) and returning a base64 JPEG in `images`. The
// surrounding agent loop — calling the API, feeding results back — lives outside
// this file; here we only translate and execute a single action faithfully.
//
// Coordinate space: OpenAI coordinates are pixels in the *screenshot* the model
// saw, origin top-left. CoreGraphics (warp / cursor read) works in the global
// display coordinate plane, which on a Retina Mac can be smaller than the
// screenshot's physical pixels. Pass the screenshot size via ExecuteOptions so
// coordinates are mapped into that plane; without it they pass through 1:1
// (correct only when the screenshot already matches the display coordinates).
//
// Reference: https://developers.openai.com/api/docs/guides/tools-computer-use

import * as actions from "./actions.ts";
import * as cg from "./cg.ts";
import type { HelperClient } from "./ipc.ts";
import { lookupKeyUsage, resolveChar } from "./keymap.ts";
import { lookupModifier } from "./protocol.ts";

export interface Point {
  x: number;
  y: number;
}

// The nine action types the tool can emit. Optional fields are filled with
// defaults by `parseAction`, so executors see a fully-populated shape.
export type ComputerAction =
  | { type: "click"; x: number; y: number; button: string; keys: string[] }
  | { type: "double_click"; x: number; y: number; button: string; keys: string[] }
  | { type: "move"; x: number; y: number }
  | { type: "scroll"; x: number; y: number; scrollX: number; scrollY: number; keys: string[] }
  | { type: "keypress"; keys: string[] }
  | { type: "type"; text: string }
  | { type: "drag"; path: Point[]; keys: string[] }
  | { type: "wait"; ms: number }
  | { type: "screenshot" };

const DEFAULT_WAIT_MS = 1000;

// `type` longer than this goes through the clipboard (paste) instead of
// key-by-key HID. Per-key injection is ~20ms/char, so a few hundred chars would
// overrun the helper IPC timeout — and because the helper serves one connection
// serially, that timed-out key_seq then stalls the auto-screenshot's injected
// key_tap, whose uncaught timeout aborts the whole run. Paste sidesteps all of it.
const PASTE_THRESHOLD = 200;

// One HID wheel detent per this many logical px of requested scroll. A moderate
// default; the precise feel (and the sign, below) want one live confirmation and
// are trivially tuned here.
const SCROLL_PX_PER_DETENT = 100;

// --- pure mappings (exported for unit tests) --------------------------------

// OpenAI button name -> HID button number. `wheel` is the middle button;
// `back`/`forward` are the standard side buttons 4/5 (HID supports up to 32).
export function cuButtonToHid(button: string): number {
  switch (button.trim().toLowerCase()) {
    case "":
    case "left":
    case "primary":
      return 1;
    case "right":
    case "secondary":
      return 2;
    case "middle":
    case "wheel":
      return 3;
    case "back":
      return 4;
    case "forward":
      return 5;
    default:
      throw new Error(`computer-use: unsupported mouse button "${button}"`);
  }
}

// OpenAI key names follow the web KeyboardEvent vocabulary, uppercased. Most
// resolve directly against our key table / modifier aliases once lowercased;
// only these spellings need remapping.
const CU_KEY_ALIASES: Record<string, string> = {
  ARROWUP: "up",
  ARROWDOWN: "down",
  ARROWLEFT: "left",
  ARROWRIGHT: "right",
  // The reference runtime maps DELETE -> forward-delete (BACKSPACE -> backspace).
  // We follow it. If a live mac integration shows the model means the Backspace
  // key, change this single entry to "backspace".
  DELETE: "forwarddelete",
  DEL: "forwarddelete",
};

function normalizeCuKey(raw: string): string {
  const up = raw.trim().toUpperCase();
  return CU_KEY_ALIASES[up] ?? raw.trim().toLowerCase();
}

// Resolve an OpenAI key array into one simultaneous chord: modifier names fold
// into the mask, the rest become HID usage codes. Used by `keypress` and by the
// modifier-held spatial actions (shift-click / cmd-click).
export function resolveCuKeys(cuKeys: string[]): { keys: number[]; modifiers: number } {
  let modifiers = 0;
  const keys: number[] = [];
  for (const raw of cuKeys) {
    const token = normalizeCuKey(raw);
    const mod = lookupModifier(token);
    if (mod !== undefined) {
      modifiers |= mod;
      continue;
    }
    const usage = lookupKeyUsage(token);
    if (usage !== undefined) {
      keys.push(usage);
      continue;
    }
    // Last resort: a single printable character sent literally (e.g. "/" or a
    // shifted symbol). Resolve via the live keyboard layout first so non-US
    // physical key positions (JIS etc.) are honored, falling back to the static
    // US table.
    const lit = raw.trim();
    const ascii = lit.length === 1 && lit >= " " && lit <= "~";
    const ch = (ascii ? cg.resolveCharByLayout(lit) : null) ?? resolveChar(lit);
    if (ch) {
      keys.push(ch.usage);
      modifiers |= ch.modifiers;
      continue;
    }
    throw new Error(`computer-use: unsupported key "${raw}"`);
  }
  return { keys, modifiers };
}

// OpenAI scroll deltas are pixel amounts (already mapped to display coordinates
// by the caller). Map to discrete wheel detents. Vertical sign flips because this
// project's convention is negative v = scroll down (see README) while OpenAI's
// positive scrollY = scroll down.
export function scrollToWheel(scrollX: number, scrollY: number): { v: number; h: number } {
  const detents = (px: number): number =>
    px === 0 ? 0 : Math.sign(px) * Math.max(1, Math.round(Math.abs(px) / SCROLL_PX_PER_DETENT));
  return { v: -detents(scrollY) || 0, h: detents(scrollX) }; // `|| 0` normalizes -0 -> 0
}

// --- parsing ----------------------------------------------------------------

function asRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null) throw new Error("computer-use: action must be an object");
  return raw as Record<string, unknown>;
}

function reqNum(o: Record<string, unknown>, key: string): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`computer-use: "${key}" must be a number`);
  return v;
}

// First finite number among the candidate keys (handles snake_case/camelCase).
function optNum(o: Record<string, unknown>, keys: string[], dflt: number): number {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return dflt;
}

function optNonNegativeNum(o: Record<string, unknown>, keys: string[], dflt: number): number {
  const v = optNum(o, keys, dflt);
  if (v < 0) throw new Error(`computer-use: "${keys[0]}" must be non-negative`);
  return v;
}

function reqStr(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== "string") throw new Error(`computer-use: "${key}" must be a string`);
  return v;
}

function optStr(o: Record<string, unknown>, key: string, dflt: string): string {
  const v = o[key];
  return typeof v === "string" ? v : dflt;
}

function optStrArray(o: Record<string, unknown>, key: string): string[] {
  const v = o[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new Error(`computer-use: "${key}" must be an array of strings`);
  return v as string[];
}

function reqStrArray(o: Record<string, unknown>, key: string): string[] {
  const v = o[key];
  if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== "string"))
    throw new Error(`computer-use: "${key}" must be a non-empty array of strings`);
  return v as string[];
}

// A drag path point is either {x, y} or [x, y].
function readPoint(pt: unknown): Point {
  if (Array.isArray(pt)) {
    const [x, y] = pt;
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  } else if (typeof pt === "object" && pt !== null) {
    const o = pt as Record<string, unknown>;
    if (typeof o.x === "number" && typeof o.y === "number" && Number.isFinite(o.x) && Number.isFinite(o.y)) return { x: o.x, y: o.y };
  }
  throw new Error("computer-use: drag path point must be {x,y} or [x,y]");
}

function pointButtonKeys(o: Record<string, unknown>): { x: number; y: number; button: string; keys: string[] } {
  return { x: reqNum(o, "x"), y: reqNum(o, "y"), button: optStr(o, "button", "left"), keys: optStrArray(o, "keys") };
}

// Validate and normalize one raw action object (e.g. from a computer_call).
// Throws on anything malformed; ignores unknown extra fields.
export function parseAction(raw: unknown): ComputerAction {
  const o = asRecord(raw);
  const type = o.type;
  if (typeof type !== "string") throw new Error('computer-use: action is missing a string "type"');
  switch (type) {
    case "click":
      return { type, ...pointButtonKeys(o) };
    case "double_click":
      return { type, ...pointButtonKeys(o) };
    case "move":
      return { type, x: reqNum(o, "x"), y: reqNum(o, "y") };
    case "scroll":
      return {
        type,
        x: reqNum(o, "x"),
        y: reqNum(o, "y"),
        scrollX: optNum(o, ["scroll_x", "scrollX"], 0),
        scrollY: optNum(o, ["scroll_y", "scrollY"], 0),
        keys: optStrArray(o, "keys"),
      };
    case "keypress":
      return { type, keys: reqStrArray(o, "keys") };
    case "type":
      return { type, text: reqStr(o, "text") };
    case "drag": {
      const path = o.path;
      if (!Array.isArray(path) || path.length < 2)
        throw new Error('computer-use: drag "path" needs at least 2 points');
      return { type, path: path.map(readPoint), keys: optStrArray(o, "keys") };
    }
    case "wait":
      return { type, ms: optNonNegativeNum(o, ["ms"], DEFAULT_WAIT_MS) };
    case "screenshot":
      return { type };
    default:
      throw new Error(`computer-use: unsupported action type "${type}"`);
  }
}

// --- execution --------------------------------------------------------------

export interface ExecuteOptions {
  // Pixel size of the screenshot the model based its coordinates on. When given,
  // coordinates and scroll deltas are mapped into the display coordinate plane.
  // REQUIRED for correct landing on Retina (where the screenshot is larger than
  // the logical resolution). Omit only when they already match.
  sourceWidth?: number;
  sourceHeight?: number;
  // Compression for the `screenshot` action (see screenshot.ts defaults).
  screenshotMaxEdge?: number;
  screenshotQuality?: number;
}

export interface ActionResult {
  type: string;
  status: "performed" | "skipped";
  detail: string;
  // Present only for `screenshot`: a single base64 JPEG of the main display (see screenshot.ts).
  images?: string[];
}

function displayScale(opts: ExecuteOptions): { sx: number; sy: number } {
  if (
    opts.sourceWidth === undefined ||
    opts.sourceHeight === undefined ||
    !Number.isFinite(opts.sourceWidth) ||
    !Number.isFinite(opts.sourceHeight) ||
    opts.sourceWidth <= 0 ||
    opts.sourceHeight <= 0
  ) {
    return { sx: 1, sy: 1 };
  }
  try {
    const size = cg.mainDisplaySize();
    return { sx: size.width / opts.sourceWidth, sy: size.height / opts.sourceHeight };
  } catch {
    return { sx: 1, sy: 1 }; // CG unavailable — fall back to 1:1
  }
}

// Hold a chord of modifier/keys for the duration of a spatial action (e.g.
// shift-click). A no-op when no keys accompany the action.
async function withHeldChord<T>(h: HelperClient, cuKeys: string[], fn: () => Promise<T>): Promise<T> {
  if (cuKeys.length === 0) return fn();
  const { keys, modifiers } = resolveCuKeys(cuKeys);
  if (keys.length === 0 && modifiers === 0) return fn();
  await actions.keyDownResolved(h, keys, modifiers);
  try {
    return await fn();
  } finally {
    await actions.keyUpResolved(h, keys, modifiers);
  }
}

function performed(type: string, detail = ""): ActionResult {
  return { type, status: "performed", detail };
}

function fmt(p: Point): string {
  return `${Math.round(p.x)},${Math.round(p.y)}`;
}

// Execute one parsed action against the live helper. Returns what happened; the
// `screenshot` action carries a base64 JPEG in `images` (main display only).
export async function executeAction(
  h: HelperClient,
  action: ComputerAction,
  opts: ExecuteOptions = {},
): Promise<ActionResult> {
  const { sx, sy } = displayScale(opts);
  const at = (x: number, y: number): Point => ({ x: x * sx, y: y * sy });

  switch (action.type) {
    case "click": {
      const p = at(action.x, action.y);
      await withHeldChord(h, action.keys, () => actions.clickAt(h, p.x, p.y, cuButtonToHid(action.button), 1));
      return performed(action.type, `${action.button} @ ${fmt(p)}`);
    }
    case "double_click": {
      const p = at(action.x, action.y);
      await withHeldChord(h, action.keys, () => actions.clickAt(h, p.x, p.y, cuButtonToHid(action.button), 2));
      return performed(action.type, `${action.button} @ ${fmt(p)}`);
    }
    case "move": {
      const p = at(action.x, action.y);
      // Real HID motion when possible so hover effects fire (a warp emits none);
      // otherwise warp, which lands exactly and needs no following event.
      if (cg.cursorReadAvailable()) await actions.moveToTarget(h, p.x, p.y);
      else actions.moveAbs(p.x, p.y);
      return performed(action.type, `@ ${fmt(p)}`);
    }
    case "scroll": {
      const p = at(action.x, action.y);
      const { v, h: hAxis } = scrollToWheel(action.scrollX * sx, action.scrollY * sy);
      await withHeldChord(h, action.keys, () => actions.scrollAt(h, p.x, p.y, v, hAxis));
      return performed(action.type, `v=${v} h=${hAxis} @ ${fmt(p)}`);
    }
    case "keypress": {
      const { keys, modifiers } = resolveCuKeys(action.keys);
      await actions.keyTapResolved(h, keys, modifiers);
      return performed(action.type, action.keys.join("+"));
    }
    case "type": {
      const n = [...action.text].length;
      // Long text -> clipboard paste, avoiding the per-key timeout cascade above.
      if (n > PASTE_THRESHOLD) {
        await actions.pasteText(h, action.text);
        return performed(action.type, `${n} chars (paste)`);
      }
      // Short text -> key-by-key, preserving per-keystroke semantics (incremental
      // search, key repeat). Characters no layout key can reach (e.g. CJK) make
      // typeText throw; fall back to paste rather than failing — a HID keyboard
      // can't produce those without an IME.
      try {
        await actions.typeText(h, action.text, { unicode: true });
        return performed(action.type, `${n} chars`);
      } catch (e) {
        if (e instanceof Error && /not reachable on the current keyboard layout/.test(e.message)) {
          await actions.pasteText(h, action.text);
          return performed(action.type, `${n} chars (paste)`);
        }
        throw e;
      }
    }
    case "drag": {
      const pts = action.path.map((pt) => at(pt.x, pt.y));
      await withHeldChord(h, action.keys, () => actions.dragPath(h, pts, { hardware: true }));
      return performed(action.type, `${pts.length} points`);
    }
    case "wait": {
      await Bun.sleep(action.ms);
      return performed(action.type, `${action.ms}ms`);
    }
    case "screenshot": {
      const shots = await actions.screenshot(h, {
        maxEdge: opts.screenshotMaxEdge,
        quality: opts.screenshotQuality,
      });
      return { type: action.type, status: "performed", detail: `${shots.length} screen(s)`, images: shots };
    }
  }
}

// Convenience: parse + execute one raw action object in a single call.
export async function executeRaw(h: HelperClient, raw: unknown, opts: ExecuteOptions = {}): Promise<ActionResult> {
  return executeAction(h, parseAction(raw), opts);
}
