// CoreGraphics access via bun:ffi — the "B hybrid" positioning half that runs
// in the user session (the root helper has no window-server and can't do this).
//
// CGPoint is two CGFloat (double) members; by the arm64/x86_64 calling
// conventions a {double,double} aggregate is passed in the same two FP registers
// as two separate double arguments, so we can declare CGWarp as (f64, f64) and
// avoid by-value struct support (verified empirically: the cursor physically
// moves). Scalar-returning display funcs are direct. Display bounds are a CGRect
// return, so Retina-safe coordinate sizing goes through the shim when available.
//
// Reading the cursor needs CGEventGetLocation, which *returns* a CGPoint by
// value — bun:ffi can't receive a struct return — so that call also goes through
// a tiny shim dylib (libvhidio_cg.dylib) and degrades gracefully if absent.

import { dlopen, FFIType } from "bun:ffi";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { dylibPath } from "./paths.ts";

const CG_FRAMEWORK = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics";

// dlopen returns a Library generic over its symbol map; aliasing it loses the
// per-symbol signatures (they collapse to `never`). FFI is inherently dynamic,
// so we model just the `.symbols` callable shape and cast return values.
type Lib = { symbols: Record<string, (...args: any[]) => unknown> };

let cg: Lib | null = null;
function lib(): Lib {
  if (!cg) {
    cg = dlopen(CG_FRAMEWORK, {
      CGMainDisplayID: { args: [], returns: FFIType.u32 },
      CGDisplayPixelsWide: { args: [FFIType.u32], returns: FFIType.u64 },
      CGDisplayPixelsHigh: { args: [FFIType.u32], returns: FFIType.u64 },
      CGWarpMouseCursorPosition: { args: [FFIType.f64, FFIType.f64], returns: FFIType.i32 },
      CGAssociateMouseAndMouseCursorPosition: { args: [FFIType.i32], returns: FFIType.i32 },
    });
  }
  return cg;
}

export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}

export function mainDisplaySize(): Size {
  const bounds = mainDisplayBounds();
  if (bounds) return { width: Math.round(bounds.width), height: Math.round(bounds.height) };

  // Fallback for source/dev runs without the shim. This is physical pixels, not
  // the CG global coordinate plane, so Retina callers should install the shim.
  const l = lib();
  const did = l.symbols.CGMainDisplayID() as number;
  return {
    width: Number(l.symbols.CGDisplayPixelsWide(did)),
    height: Number(l.symbols.CGDisplayPixelsHigh(did)),
  };
}

export function clampToDisplay(x: number, y: number): Point {
  const { width, height } = mainDisplaySize();
  return {
    x: Math.max(0, Math.min(width - 1, Math.round(x))),
    y: Math.max(0, Math.min(height - 1, Math.round(y))),
  };
}

// Absolute-position the cursor (no events; bypasses pointer acceleration).
export function warp(x: number, y: number): Point {
  const l = lib();
  const p = clampToDisplay(x, y);
  const err = l.symbols.CGWarpMouseCursorPosition(p.x, p.y) as number;
  if (err !== 0) throw new Error(`CGWarpMouseCursorPosition failed (CGError ${err})`);
  // Re-associate so a relative HID move issued right after starts from this
  // position and isn't dropped by post-warp local-event suppression.
  l.symbols.CGAssociateMouseAndMouseCursorPosition(1);
  return p;
}

export function reassociate(connected: boolean): void {
  lib().symbols.CGAssociateMouseAndMouseCursorPosition(connected ? 1 : 0);
}

// --- shim-backed features (Path A cursor read; phase-2 layout-aware typing) ---
//
// Both go through libvhidio_cg.dylib. The cursor read is the load-bearing one;
// the layout symbol may be absent in an older dylib, so it's probed separately
// and its features degrade to "unavailable" rather than failing the load.

function shimCandidates(): string[] {
  const out: string[] = [];
  if (process.env.VHIDIO_CG_DYLIB) out.push(process.env.VHIDIO_CG_DYLIB);
  out.push(dylibPath()); // ~/.local/lib/vhidio/ (or $VHIDIO_LIB_DIR)
  try {
    out.push(join(dirname(process.execPath), "libvhidio_cg.dylib"));
  } catch {
    /* execPath may be unavailable in some contexts */
  }
  out.push(join(process.cwd(), "dist/libvhidio_cg.dylib"));
  out.push(join(process.cwd(), "native/libvhidio_cg.dylib"));
  return out;
}

let shimPath: string | null | undefined; // undefined = not yet searched
function findShimPath(): string | null {
  if (shimPath !== undefined) return shimPath;
  shimPath = null;
  for (const p of shimCandidates()) {
    if (p && existsSync(p)) {
      shimPath = p;
      break;
    }
  }
  return shimPath;
}

let cursorLib: Lib | null = null;
let cursorTried = false;
function loadCursor(): Lib | null {
  if (cursorTried) return cursorLib;
  cursorTried = true;
  const path = findShimPath();
  if (!path) return null;
  try {
    cursorLib = dlopen(path, {
      vhidio_cg_cursor_location: { args: [FFIType.ptr], returns: FFIType.void },
    });
  } catch {
    cursorLib = null;
  }
  return cursorLib;
}

let layoutLib: Lib | null = null;
let layoutTried = false;
function loadLayout(): Lib | null {
  if (layoutTried) return layoutLib;
  layoutTried = true;
  const path = findShimPath();
  if (!path) return null;
  try {
    layoutLib = dlopen(path, {
      // (codepoint, uint16* out_usage, uint8* out_modifiers) -> 1 if reachable
      vhidio_cg_char_to_keystroke: { args: [FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    });
  } catch {
    layoutLib = null; // older dylib without the layout symbol
  }
  return layoutLib;
}

let boundsLib: Lib | null = null;
let boundsTried = false;
function loadBounds(): Lib | null {
  if (boundsTried) return boundsLib;
  boundsTried = true;
  const path = findShimPath();
  if (!path) return null;
  try {
    boundsLib = dlopen(path, {
      vhidio_cg_main_display_bounds: { args: [FFIType.ptr], returns: FFIType.void },
    });
  } catch {
    boundsLib = null; // older dylib without the bounds symbol
  }
  return boundsLib;
}

export function cursorReadAvailable(): boolean {
  return loadCursor() !== null;
}

function mainDisplayBounds(): { x: number; y: number; width: number; height: number } | null {
  const s = loadBounds();
  if (!s) return null;
  const out = new Float64Array(4);
  s.symbols.vhidio_cg_main_display_bounds(out);
  const width = out[2]!;
  const height = out[3]!;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { x: out[0]!, y: out[1]!, width, height };
}

// Current cursor position in screen coordinates (origin top-left, single display).
export function cursorLocation(): Point {
  const s = loadCursor();
  if (!s) {
    throw new Error(
      "cursor read unavailable: libvhidio_cg.dylib not found " +
        "(required for hardware absolute positioning / Path A; install via install.sh or set $VHIDIO_CG_DYLIB)",
    );
  }
  const out = new Float64Array(2);
  s.symbols.vhidio_cg_cursor_location(out);
  return { x: out[0]!, y: out[1]! };
}

export function layoutTypingAvailable(): boolean {
  return loadLayout() !== null;
}

// Map a character to a keystroke (HID usage + modifier mask) on the *current*
// keyboard layout. Returns null if the layout can't produce it via a single
// keystroke (e.g. emoji/CJK — those need an IME, not HID).
export function resolveCharByLayout(ch: string): { usage: number; modifiers: number } | null {
  const s = loadLayout();
  if (!s) return null;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return null;
  const usageOut = new Uint16Array(1);
  const modOut = new Uint8Array(1);
  const ok = s.symbols.vhidio_cg_char_to_keystroke(cp, usageOut, modOut) as number;
  if (!ok) return null;
  return { usage: usageOut[0]!, modifiers: modOut[0]! };
}
