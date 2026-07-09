// Unit tests for the screenshot module's pure logic — sips argv and the JXA
// clipboard-reader program text. The capture flow itself (clear -> inject
// Cmd+Shift+Ctrl+3 -> poll the clipboard -> compress) is validated live, not here.

import { describe, expect, test } from "bun:test";

import { clipboardReaderScript, sipsArgs, CLEAR_CLIPBOARD_SCRIPT, DEFAULT_MAX_EDGE, DEFAULT_QUALITY } from "./screenshot.ts";

describe("sipsArgs", () => {
  test("builds downscale + jpeg + quality + out", () => {
    expect(sipsArgs("/a/in.png", "/a/out.jpg", DEFAULT_MAX_EDGE, DEFAULT_QUALITY)).toEqual([
      "-Z", "1280", "-s", "format", "jpeg", "-s", "formatOptions", "60", "/a/in.png", "--out", "/a/out.jpg",
    ]);
  });
});

describe("clipboardReaderScript", () => {
  const script = clipboardReaderScript("/tmp/x y.png", 1234, 50);

  test("injects params, JSON-escaping the out path", () => {
    expect(script).toContain('var outPath = "/tmp/x y.png";');
    expect(script).toContain("var timeoutMs = 1234;");
    expect(script).toContain("var pollMs = 50;");
  });

  test("defines run() so `osascript -e` auto-invokes it", () => {
    expect(script).toContain("function run()");
  });

  test("prefers native PNG, then falls back to NSImage", () => {
    expect(script).toContain('pb.dataForType("public.png")');
    expect(script).toContain("initWithPasteboard");
  });

  test("rounds non-integer timing knobs", () => {
    const s = clipboardReaderScript("/p.png", 100.7, 9.2);
    expect(s).toContain("var timeoutMs = 101;");
    expect(s).toContain("var pollMs = 9;");
  });
});

describe("CLEAR_CLIPBOARD_SCRIPT", () => {
  test("calls clearContents, not just references it", () => {
    expect(CLEAR_CLIPBOARD_SCRIPT).toContain("clearContents()");
  });
});
