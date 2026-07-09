// The intent layer shared by the CLI and the MCP server.
//
// Division of labor (the "B hybrid" model):
//   - absolute positioning (move x y, drag start point) -> CGWarp, here in Bun
//   - everything hardware-level (keys, clicks, scroll, relative motion, the drag
//     motion segment) -> the root helper over IPC.
// CGWarp produces no events, so a drag's *motion* must be KIRI relative frames,
// never a warp.

import * as cg from "./cg.ts";
import type { HelperClient } from "./ipc.ts";
import { resolveChar, resolveKeyName } from "./keymap.ts";
import { lookupModifier, parseModifiers, type HelperStatus } from "./protocol.ts";

// Screen capture lives in its own module (heavy fs/spawn I/O) but is part of the
// shared intent layer; surface it here so the CLI/MCP/cua all reach it uniformly.
export { screenshot, type ScreenshotOptions, DEFAULT_MAX_EDGE, DEFAULT_QUALITY } from "./screenshot.ts";

const sleep = (ms: number) => Bun.sleep(ms);
const UTF8_LOCALE = "en_US.UTF-8";

// macOS suppresses local HID events for ~250ms after a CGWarp. When we have to
// warp and then immediately inject (click / scroll / drag), wait this out first
// so the injected event isn't swallowed. The closed-loop path avoids warps
// entirely and so needs no settle.
const WARP_SETTLE_MS = 300;

// --- keyboard ---------------------------------------------------------------

// Split positional tokens into key usages + a modifier mask. Modifier names
// given positionally (e.g. `key cmd shift a`) fold into the mask, so chords read
// naturally; `--mod` adds to the same mask.
function resolveChord(tokens: readonly string[], modNames: readonly string[]): { keys: number[]; modifiers: number } {
  let modifiers = parseModifiers(modNames);
  const keys: number[] = [];
  for (const tok of tokens) {
    const mod = lookupModifier(tok);
    if (mod !== undefined) {
      modifiers |= mod;
      continue;
    }
    const r = resolveKeyName(tok);
    keys.push(r.usage);
    modifiers |= r.modifiers;
  }
  return { keys, modifiers };
}

// Resolved-input keyboard primitives: keys are HID usage codes, modifiers a raw
// mask. The token-based wrappers below resolve names and delegate here; the
// computer-use adapter, which does its own key-name resolution, calls these
// directly. A tap is a simultaneous chord (down together, release together).
export async function keyTapResolved(h: HelperClient, keys: number[], modifiers: number): Promise<void> {
  if (keys.length === 0 && modifiers === 0) throw new Error("keyTap: nothing to press");
  await h.requestOk({ cmd: "key_tap", keys, modifiers });
}

export async function keyDownResolved(h: HelperClient, keys: number[], modifiers: number): Promise<void> {
  if (keys.length === 0 && modifiers === 0) throw new Error("keyDown: nothing to press");
  await h.requestOk({ cmd: "key_down", keys, modifiers });
}

export async function keyUpResolved(h: HelperClient, keys: number[], modifiers: number): Promise<void> {
  if (keys.length === 0 && modifiers === 0) throw new Error("keyUp: nothing to release");
  await h.requestOk({ cmd: "key_up", keys, modifiers });
}

export async function keyTap(h: HelperClient, tokens: string[], modNames: string[] = []): Promise<void> {
  const { keys, modifiers } = resolveChord(tokens, modNames);
  await keyTapResolved(h, keys, modifiers);
}

export async function keyDown(h: HelperClient, tokens: string[], modNames: string[] = []): Promise<void> {
  const { keys, modifiers } = resolveChord(tokens, modNames);
  await keyDownResolved(h, keys, modifiers);
}

export async function keyUp(h: HelperClient, tokens: string[], modNames: string[] = []): Promise<void> {
  const { keys, modifiers } = resolveChord(tokens, modNames);
  await keyUpResolved(h, keys, modifiers);
}

export interface TypeOptions {
  unicode?: boolean;
}

type Env = Record<string, string | undefined>;

function isUtf8Locale(v: string | undefined): boolean {
  return /\bUTF-?8\b/i.test(v ?? "");
}

export function pbcopyEnv(base: Env = process.env): Env {
  const env = { ...base };
  const locale = isUtf8Locale(env.LANG) ? env.LANG! : UTF8_LOCALE;
  env.LANG = locale;
  env.LC_CTYPE = isUtf8Locale(env.LC_CTYPE) ? env.LC_CTYPE : locale;
  env.LC_ALL = isUtf8Locale(env.LC_ALL) ? env.LC_ALL : locale;
  return env;
}

// Type a string. v1 maps US-ASCII; with `unicode`, characters outside ASCII are
// mapped via the current keyboard layout (phase-2, requires the layout shim).
export async function typeText(h: HelperClient, text: string, opts: TypeOptions = {}): Promise<void> {
  const taps: Array<{ keys: number[]; modifiers: number }> = [];
  const unsupported: string[] = [];
  for (const ch of text) {
    // Resolve printable ASCII through the live keyboard layout first, so non-US
    // physical key positions are honored (e.g. a JIS kbdType, where ':' is the
    // quote key unshifted and Shift+';' is '+'). Falls back to the static US
    // table when the layout shim is unavailable or can't reach the char. Control
    // chars / named keys stay on the static path; with `unicode`, non-ASCII still
    // uses the layout as a last resort (unchanged behavior).
    const printableAscii = ch >= " " && ch <= "~";
    let r = printableAscii ? cg.resolveCharByLayout(ch) : null;
    if (!r) r = resolveChar(ch);
    if (!r && opts.unicode) r = cg.resolveCharByLayout(ch);
    if (r) taps.push({ keys: [r.usage], modifiers: r.modifiers });
    else unsupported.push(ch);
  }
  if (unsupported.length > 0) {
    const list = [...new Set(unsupported)].join("");
    if (!opts.unicode) {
      throw new Error(
        `type: unsupported characters for US-ASCII: "${list}". ` +
          `Pass --unicode to map via the current keyboard layout.`,
      );
    }
    if (!cg.layoutTypingAvailable()) {
      throw new Error(`type --unicode: layout mapping unavailable (libvhidio_cg.dylib missing the layout symbol).`);
    }
    throw new Error(
      `type: characters not reachable on the current keyboard layout (need an IME, not HID): "${list}"`,
    );
  }
  if (taps.length > 0) {
    // The helper injects each tap with a dwell+gap of ~20ms, so a long string can
    // run well past the IPC default (15s). Scale the deadline to the tap count so
    // a CLI `type` of a big string can't time out mid-injection. (The cua path
    // sends long / non-ASCII text via the clipboard instead — see pasteText.)
    await h.requestOk({ cmd: "key_seq", taps }, Math.max(15000, taps.length * 30 + 5000));
  }
}

// Enter text via the clipboard rather than key-by-key: write it with `pbcopy`,
// then inject Cmd+V. For text that per-key injection handles badly — long strings
// (key_seq is ~20ms/char, so hundreds of chars overrun the IPC timeout) and
// characters no keyboard-layout key can reach (CJK and the like, which a HID
// keyboard cannot produce without an IME). Replaces the clipboard contents, which
// is acceptable here (the screenshot path already commandeers it).
export async function pasteText(h: HelperClient, text: string): Promise<void> {
  if (text.length === 0) return;
  const proc = Bun.spawnSync(["/usr/bin/pbcopy"], { env: pbcopyEnv(), stdin: Buffer.from(text, "utf8") });
  if (!proc.success) {
    const err = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(`pasteText: pbcopy failed (exit ${proc.exitCode}${err ? `: ${err}` : ""})`);
  }
  await keyTap(h, ["v"], ["cmd"]); // Cmd+V
  // Hold until the focused app has consumed the paste (read the pasteboard). The
  // cua loop screenshots right after typing, and screenshot() CLEARS the clipboard
  // (screenshot.ts) — so this is the window the app has to process Cmd+V before the
  // pasteboard is wiped. Too short and a slow app pastes empty; 350ms is invisible
  // inside a loop whose every step already takes seconds.
  await sleep(350);
}

// --- mouse ------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

// Absolute positioning via CGWarp (instant, no events; the default `move x y`).
export function moveAbs(x: number, y: number): Point {
  return cg.warp(x, y);
}

export async function moveRel(h: HelperClient, dx: number, dy: number): Promise<void> {
  await h.requestOk({ cmd: "move_rel", dx: Math.round(dx), dy: Math.round(dy) });
}

export async function click(h: HelperClient, button: number, count = 1): Promise<void> {
  await h.requestOk({ cmd: "click", button, count });
}

export async function scroll(h: HelperClient, v: number, hAxis = 0): Promise<void> {
  await h.requestOk({ cmd: "scroll", v: Math.round(v), h: Math.round(hAxis) });
}

// Closed-loop absolute positioning with real HID motion (Path A, phase-2).
// Reads the cursor, sends a damped relative step, repeats until within
// tolerance. Proportional control converges regardless of the (nonlinear)
// pointer-acceleration curve, without mutating the global accel setting.
export interface ClosedLoopOptions {
  tolerance?: number;
  maxIterations?: number;
  gain?: number;
  maxStep?: number;
}

export async function moveToTarget(
  h: HelperClient,
  targetX: number,
  targetY: number,
  opts: ClosedLoopOptions = {},
): Promise<Point> {
  const tolerance = opts.tolerance ?? 2;
  const maxIterations = opts.maxIterations ?? 60;
  const gain = opts.gain ?? 0.5;
  const maxStep = opts.maxStep ?? 90;
  const target = cg.clampToDisplay(targetX, targetY);

  let last = cg.cursorLocation();
  for (let i = 0; i < maxIterations; i++) {
    const cur = cg.cursorLocation();
    last = cur;
    const ex = target.x - cur.x;
    const ey = target.y - cur.y;
    if (Math.abs(ex) <= tolerance && Math.abs(ey) <= tolerance) return cur;
    // Steps MUST be integers (HID frames are int8); cursor coords are fractional.
    const step = (e: number): number => {
      if (Math.abs(e) <= 4) return Math.round(e); // near 1:1 fine approach
      return Math.max(-maxStep, Math.min(maxStep, Math.round(e * gain)));
    };
    await h.requestOk({ cmd: "move_rel", dx: step(ex), dy: step(ey) });
    await sleep(8); // let the move land before re-reading
  }
  return last;
}

export async function moveAbsHardware(h: HelperClient, x: number, y: number, opts?: ClosedLoopOptions): Promise<Point> {
  if (!cg.cursorReadAvailable()) {
    throw new Error("hardware absolute move needs cursor read (libvhidio_cg.dylib); falling back: use plain `move`");
  }
  return moveToTarget(h, x, y, opts);
}

// Place the pointer at an absolute (x,y) in preparation for an injected event
// (click / scroll / drag). Prefers real HID motion (closed loop) so the event
// that follows isn't eaten by post-warp event suppression; falls back to a warp
// plus a settle wait when cursor read is unavailable.
export async function positionPointer(h: HelperClient, x: number, y: number): Promise<Point> {
  if (cg.cursorReadAvailable()) return moveToTarget(h, x, y);
  const p = cg.warp(x, y);
  await sleep(WARP_SETTLE_MS);
  return p;
}

// Position at (x,y), then click. Returns where the pointer landed.
export async function clickAt(h: HelperClient, x: number, y: number, button = 1, count = 1): Promise<Point> {
  const p = await positionPointer(h, x, y);
  await click(h, button, count);
  return p;
}

// Position at (x,y), then scroll there (macOS routes wheel events to the window
// under the pointer). A zero delta just positions — the helper rejects 0/0.
export async function scrollAt(h: HelperClient, x: number, y: number, v: number, hAxis = 0): Promise<Point> {
  const p = await positionPointer(h, x, y);
  if (v !== 0 || hAxis !== 0) await scroll(h, v, hAxis);
  return p;
}

export interface DragOptions {
  button?: number;
  hardware?: boolean;
}

// Press at the first point, move with the button held (real mouseDragged events)
// through every subsequent point, release at the last. Needs >=2 points.
//
// The motion is KIRI-relative because CGWarp emits no events: with `hardware`
// each leg is the closed loop (pixel-accurate); otherwise each leg is one
// relative delta along the intended path (accepts pointer-accel drift). The
// start is positioned via KIRI when possible — a warp would suppress the
// opening drag frames for ~250ms.
export async function dragPath(h: HelperClient, points: Point[], opts: DragOptions = {}): Promise<void> {
  if (points.length < 2) throw new Error("drag: need at least 2 path points");
  const button = opts.button ?? 1;
  const start = points[0]!;
  const closedLoop = cg.cursorReadAvailable();

  if (closedLoop) await moveToTarget(h, start.x, start.y);
  else {
    cg.warp(start.x, start.y);
    await sleep(WARP_SETTLE_MS);
  }

  await h.requestOk({ cmd: "button_down", button });
  try {
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1]!;
      const to = points[i]!;
      if (closedLoop && opts.hardware) await moveToTarget(h, to.x, to.y);
      else await h.requestOk({ cmd: "move_rel", dx: Math.round(to.x - from.x), dy: Math.round(to.y - from.y) });
    }
  } finally {
    await h.requestOk({ cmd: "button_up", button });
  }
}

// Two-point drag (the CLI/MCP surface): start -> end with the button held.
export async function drag(
  h: HelperClient,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  opts: DragOptions = {},
): Promise<void> {
  await dragPath(h, [{ x: x1, y: y1 }, { x: x2, y: y2 }], opts);
}

export async function reset(h: HelperClient): Promise<void> {
  await h.requestOk({ cmd: "reset" });
}

// --- status -----------------------------------------------------------------

export interface StatusReport {
  helper: {
    reachable: boolean;
    error?: string;
    status?: HelperStatus;
  };
  display: { width: number; height: number } | null;
  cursorReadAvailable: boolean;
  layoutTypingAvailable: boolean;
}

export async function gatherStatus(connect: () => Promise<HelperClient>): Promise<StatusReport> {
  const report: StatusReport = {
    helper: { reachable: false },
    display: null,
    cursorReadAvailable: false,
    layoutTypingAvailable: false,
  };

  try {
    report.display = cg.mainDisplaySize();
    report.cursorReadAvailable = cg.cursorReadAvailable();
    report.layoutTypingAvailable = cg.layoutTypingAvailable();
  } catch {
    /* CG unavailable (non-macOS / headless) — leave defaults */
  }

  try {
    const h = await connect();
    try {
      const res = (await h.request({ cmd: "status" })) as HelperStatus;
      report.helper = { reachable: true, status: res };
    } finally {
      h.close();
    }
  } catch (e) {
    report.helper = { reachable: false, error: e instanceof Error ? e.message : String(e) };
  }

  return report;
}
