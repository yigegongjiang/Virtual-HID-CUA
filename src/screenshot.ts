// Screen capture by *injecting* the system shortcut Cmd+Shift+Ctrl+3, not by a
// programmatic grab. The WindowServer performs the capture as if the user pressed
// the keys, so it needs ZERO TCC "Screen Recording" permission — unlike
// `screencapture`/ScreenCaptureKit, which fail with "could not create image from
// display" in a spawned process that lacks the grant. KIRI is a real HID device,
// so the keystroke isn't a synthetic CGEvent and isn't suppressed.
//
// Cmd+Shift+Ctrl+3 captures the MAIN display straight to the clipboard — nothing
// hits the desktop and there's no ~5s thumbnail dwell. Flow: clear the pasteboard
// -> inject the shortcut -> poll the pasteboard via `osascript` (JXA/NSPasteboard)
// until an image lands, written out as PNG -> sips-compress to JPEG -> base64.
// Returns a SINGLE-element array (the clipboard only ever holds one image); the
// array shape is preserved so callers written for the old per-display result need
// no change.

import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HelperClient } from "./ipc.ts";
import { KEY_USAGE } from "./keymap.ts";
import { MODIFIERS } from "./protocol.ts";

export const DEFAULT_MAX_EDGE = 1280;
export const DEFAULT_QUALITY = 60;

// Clipboard capture lands within a few hundred ms (no thumbnail-overlay dwell),
// so poll tightly.
const POLL_MS = 100;
const TIMEOUT_MS = 10000;

const OSASCRIPT = "/usr/bin/osascript";
const SIPS = "/usr/bin/sips";
export const CLEAR_CLIPBOARD_SCRIPT = 'ObjC.import("AppKit");$.NSPasteboard.generalPasteboard.clearContents();';

export interface ScreenshotOptions {
  maxEdge?: number; // sips -Z longest edge (downscale only); default 1280
  quality?: number; // JPEG quality 0..100; default 60
  // Test/advanced knobs (timing); defaults are correct for real use.
  pollMs?: number;
  timeoutMs?: number;
}

// --- pure helpers (exported for unit tests) ---------------------------------

export function sipsArgs(src: string, dst: string, maxEdge: number, quality: number): string[] {
  return ["-Z", String(maxEdge), "-s", "format", "jpeg", "-s", "formatOptions", String(quality), src, "--out", dst];
}

// JXA program (run by `osascript -l JavaScript -e`, which auto-invokes `run()` and
// prints its return value). Polls the clipboard until an image appears and writes
// it to `outPath` as PNG. Prefers the pasteboard's native `public.png` (the
// screenshot's own format — zero re-encode), falling back to NSImage for any other
// image type (e.g. a TIFF another app may have left). Prints one of:
// "png" | "tiff" | "writefail" | "timeout".
export function clipboardReaderScript(outPath: string, timeoutMs: number, pollMs: number): string {
  return `ObjC.import("AppKit");
function run() {
  var outPath = ${JSON.stringify(outPath)};
  var timeoutMs = ${Math.round(timeoutMs)};
  var pollMs = ${Math.round(pollMs)};
  var pb = $.NSPasteboard.generalPasteboard;
  var start = $.NSDate.date.timeIntervalSince1970;
  while (($.NSDate.date.timeIntervalSince1970 - start) * 1000 < timeoutMs) {
    var png = pb.dataForType("public.png");
    if (png && !png.isNil() && png.length > 0) {
      return png.writeToFileAtomically(outPath, true) ? "png" : "writefail";
    }
    var img = $.NSImage.alloc.initWithPasteboard(pb);
    if (img && !img.isNil()) {
      var rep = $.NSBitmapImageRep.alloc.initWithData(img.TIFFRepresentation);
      var out = rep.representationUsingTypeProperties(4, $.NSDictionary.dictionary);
      if (out && !out.isNil() && out.writeToFileAtomically(outPath, true)) return "tiff";
      return "writefail";
    }
    $.NSThread.sleepForTimeInterval(pollMs / 1000);
  }
  return "timeout";
}`;
}

// --- implementation ---------------------------------------------------------

// Drop whatever is on the clipboard so the post-capture poll can't latch onto a
// stale image. The capture overwrites the clipboard anyway, so the success path
// loses nothing.
function clearClipboard(): void {
  Bun.spawnSync([OSASCRIPT, "-l", "JavaScript", "-e", CLEAR_CLIPBOARD_SCRIPT]);
}

// Inject Cmd+Shift+Ctrl+3 — capture the main display to the clipboard. Built
// directly from the protocol so this module needs no dependency on the actions
// layer.
async function injectClipboardCapture(h: HelperClient): Promise<void> {
  await h.requestOk({
    cmd: "key_tap",
    keys: [KEY_USAGE["3"]!],
    modifiers: MODIFIERS.command | MODIFIERS.shift | MODIFIERS.ctrl,
  });
}

function compressToJpeg(src: string, dst: string, maxEdge: number, quality: number): void {
  const r = Bun.spawnSync([SIPS, ...sipsArgs(src, dst, maxEdge, quality)]);
  if (!r.success) throw new Error(`sips failed for ${src}: ${new TextDecoder().decode(r.stderr).trim() || `exit ${r.exitCode}`}`);
}

// One capture attempt: clear the clipboard, inject the shortcut, poll the
// pasteboard until an image lands (or `timeoutMs` elapses). Returns the JXA
// status word ("png"|"tiff"|"writefail"|"timeout") plus any stderr.
async function attemptCapture(h: HelperClient, pngPath: string, timeoutMs: number, pollMs: number): Promise<{ status: string; stderr: string }> {
  clearClipboard();
  await injectClipboardCapture(h);
  const r = Bun.spawnSync([OSASCRIPT, "-l", "JavaScript", "-e", clipboardReaderScript(pngPath, timeoutMs, pollMs)]);
  return {
    status: new TextDecoder().decode(r.stdout).trim(),
    stderr: new TextDecoder().decode(r.stderr).trim(),
  };
}

// Best-effort context for a capture that produced no image. The injected
// Cmd+Shift+Ctrl+3 is silently swallowed while Secure Event Input is active
// (a focused password field, SSH secure-keyboard-entry, or the lock screen),
// which is the dominant cause of a clean timeout. Surface its holder + the
// frontmost app so the next occurrence self-identifies instead of being a
// blind timeout. Both probes are spawned only on the failure path.
function captureDiagnostics(): string {
  const parts: string[] = [];
  try {
    const io = Bun.spawnSync(["/usr/sbin/ioreg", "-l", "-w", "0"]);
    const m = new TextDecoder().decode(io.stdout).match(/"kCGSSessionSecureInputPID"\s*=\s*(\d+)/);
    const pid = m ? Number(m[1]) : 0;
    if (pid > 0) {
      const ps = Bun.spawnSync(["/bin/ps", "-p", String(pid), "-o", "comm="]);
      const name = new TextDecoder().decode(ps.stdout).trim() || "?";
      parts.push(`SecureInput active: pid ${pid} (${name}) — it eats the screenshot hotkey`);
    } else {
      parts.push("SecureInput: none");
    }
  } catch { /* probe is best-effort */ }
  try {
    const fg = Bun.spawnSync([OSASCRIPT, "-e", 'tell application "System Events" to name of first process whose frontmost is true']);
    const app = new TextDecoder().decode(fg.stdout).trim();
    if (app) parts.push(`frontmost: ${app}`);
  } catch { /* probe is best-effort */ }
  return parts.length ? ` [${parts.join("; ")}]` : "";
}

// Capture the main display via the injected clipboard shortcut and return its
// base64 JPEG. The result is a single-element array: Cmd+Shift+Ctrl+3 captures
// only the main screen and the clipboard holds one image, but the array shape is
// preserved so existing callers (one element per display) need no change.
export async function screenshot(h: HelperClient, opts: ScreenshotOptions = {}): Promise<string[]> {
  const maxEdge = opts.maxEdge ?? DEFAULT_MAX_EDGE;
  const quality = opts.quality ?? DEFAULT_QUALITY;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const pollMs = opts.pollMs ?? POLL_MS;

  const base = join(tmpdir(), `vhidio-clip.${process.pid}.${Date.now()}`);
  const pngPath = `${base}.png`;
  const jpgPath = `${base}.jpg`;

  // Two attempts, one retry built in here (so the CLI/MCP/serve callers all get
  // it — serve no longer wraps its own). A capture failure is rarely a one-off
  // dropped key: a bare re-call never helped because it re-ran the identical
  // attempt while a *persistent* condition still held. So before retrying,
  // `reset` the virtual HID device to lift any stuck keys/modifiers — which our
  // own clipboard-paste path (Cmd+V) can leave behind — then re-inject clean.
  let res = await attemptCapture(h, pngPath, timeoutMs, pollMs);
  if (res.status !== "png" && res.status !== "tiff") {
    await h.requestOk({ cmd: "reset" }).catch(() => {}); // release any stuck keys/mods
    await Bun.sleep(300);
    res = await attemptCapture(h, pngPath, timeoutMs, pollMs);
  }
  if (res.status !== "png" && res.status !== "tiff") {
    throw new Error(`screenshot: no image on clipboard within ${timeoutMs}ms after 2 attempts (injected Cmd+Shift+Ctrl+3); osascript=${res.status || "(no output)"}${res.stderr ? `; stderr=${res.stderr}` : ""}${captureDiagnostics()}`);
  }

  try {
    compressToJpeg(pngPath, jpgPath, maxEdge, quality);
    return [Buffer.from(await Bun.file(jpgPath).arrayBuffer()).toString("base64")];
  } finally {
    await unlink(pngPath).catch(() => {}); // PNG written from the clipboard — ours
    await unlink(jpgPath).catch(() => {}); // temp JPEG — ours
  }
}
