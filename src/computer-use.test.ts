// Unit tests for the OpenAI computer-use adapter's pure mapping logic — the
// error-prone part (parsing, key/button mapping, scroll sign). The spatial
// execution (cursor/helper) is validated live, not here.

import { describe, expect, test } from "bun:test";

import { cuButtonToHid, parseAction, resolveCuKeys, scrollToWheel } from "./computer-use.ts";
import { KEY_USAGE } from "./keymap.ts";
import { MODIFIERS } from "./protocol.ts";

describe("parseAction", () => {
  test("click fills button/keys defaults", () => {
    expect(parseAction({ type: "click", x: 10, y: 20 })).toEqual({
      type: "click",
      x: 10,
      y: 20,
      button: "left",
      keys: [],
    });
  });

  test("click keeps explicit button and modifier keys", () => {
    expect(parseAction({ type: "click", x: 1, y: 2, button: "right", keys: ["SHIFT"] })).toEqual({
      type: "click",
      x: 1,
      y: 2,
      button: "right",
      keys: ["SHIFT"],
    });
  });

  test("double_click", () => {
    expect(parseAction({ type: "double_click", x: 3, y: 4 }).type).toBe("double_click");
  });

  test("move", () => {
    expect(parseAction({ type: "move", x: 5, y: 6 })).toEqual({ type: "move", x: 5, y: 6 });
  });

  test("scroll accepts snake_case", () => {
    expect(parseAction({ type: "scroll", x: 1, y: 2, scroll_x: 3, scroll_y: 4 })).toEqual({
      type: "scroll",
      x: 1,
      y: 2,
      scrollX: 3,
      scrollY: 4,
      keys: [],
    });
  });

  test("scroll accepts camelCase and defaults deltas to 0", () => {
    expect(parseAction({ type: "scroll", x: 1, y: 2, scrollY: 9 })).toEqual({
      type: "scroll",
      x: 1,
      y: 2,
      scrollX: 0,
      scrollY: 9,
      keys: [],
    });
  });

  test("keypress requires a non-empty key array", () => {
    expect(parseAction({ type: "keypress", keys: ["CTRL", "a"] })).toEqual({ type: "keypress", keys: ["CTRL", "a"] });
    expect(() => parseAction({ type: "keypress", keys: [] })).toThrow();
  });

  test("type", () => {
    expect(parseAction({ type: "type", text: "hi" })).toEqual({ type: "type", text: "hi" });
  });

  test("drag reads {x,y} points", () => {
    expect(parseAction({ type: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] })).toEqual({
      type: "drag",
      path: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
      keys: [],
    });
  });

  test("drag reads [x,y] points", () => {
    const a = parseAction({ type: "drag", path: [[1, 2], [3, 4], [5, 6]] });
    if (a.type !== "drag") throw new Error("expected drag");
    expect(a.path).toEqual([{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }]);
  });

  test("drag rejects fewer than 2 points", () => {
    expect(() => parseAction({ type: "drag", path: [{ x: 1, y: 2 }] })).toThrow();
  });

  test("drag rejects non-finite points", () => {
    expect(() => parseAction({ type: "drag", path: [{ x: 1, y: 2 }, { x: Number.NaN, y: 4 }] })).toThrow();
  });

  test("wait defaults ms and accepts an explicit value", () => {
    expect(parseAction({ type: "wait" })).toEqual({ type: "wait", ms: 1000 });
    expect(parseAction({ type: "wait", ms: 250 })).toEqual({ type: "wait", ms: 250 });
    expect(() => parseAction({ type: "wait", ms: -1 })).toThrow();
  });

  test("screenshot", () => {
    expect(parseAction({ type: "screenshot" })).toEqual({ type: "screenshot" });
  });

  test("rejects unknown type and malformed input", () => {
    expect(() => parseAction({ type: "frobnicate" })).toThrow();
    expect(() => parseAction({ type: "click", x: 1 })).toThrow(); // missing y
    expect(() => parseAction(null)).toThrow();
    expect(() => parseAction({})).toThrow(); // no type
  });
});

describe("cuButtonToHid", () => {
  test("maps every documented button", () => {
    expect(cuButtonToHid("left")).toBe(1);
    expect(cuButtonToHid("")).toBe(1);
    expect(cuButtonToHid("right")).toBe(2);
    expect(cuButtonToHid("middle")).toBe(3);
    expect(cuButtonToHid("wheel")).toBe(3);
    expect(cuButtonToHid("back")).toBe(4);
    expect(cuButtonToHid("forward")).toBe(5);
  });

  test("throws on an unknown button", () => {
    expect(() => cuButtonToHid("sideways")).toThrow();
  });
});

describe("resolveCuKeys", () => {
  test("named key", () => {
    expect(resolveCuKeys(["ENTER"])).toEqual({ keys: [KEY_USAGE.enter!], modifiers: 0 });
  });

  test("modifier folds into the mask (Ctrl+A)", () => {
    expect(resolveCuKeys(["CTRL", "A"])).toEqual({ keys: [KEY_USAGE.a!], modifiers: MODIFIERS.ctrl });
  });

  test("multiple modifiers (Cmd+Shift+T)", () => {
    expect(resolveCuKeys(["CMD", "SHIFT", "T"])).toEqual({
      keys: [KEY_USAGE.t!],
      modifiers: MODIFIERS.command | MODIFIERS.shift,
    });
  });

  test("arrow alias", () => {
    expect(resolveCuKeys(["ARROWDOWN"])).toEqual({ keys: [KEY_USAGE.down!], modifiers: 0 });
  });

  test("DELETE maps to forward-delete (reference semantics)", () => {
    expect(resolveCuKeys(["DELETE"])).toEqual({ keys: [KEY_USAGE.forwarddelete!], modifiers: 0 });
  });

  test("modifier-only chord", () => {
    expect(resolveCuKeys(["SHIFT"])).toEqual({ keys: [], modifiers: MODIFIERS.shift });
  });

  test("literal printable symbol falls back through resolveChar", () => {
    expect(resolveCuKeys(["/"])).toEqual({ keys: [KEY_USAGE["/"]!], modifiers: 0 });
  });

  test("throws on an unknown key", () => {
    expect(() => resolveCuKeys(["KP_HYPER"])).toThrow();
  });
});

describe("scrollToWheel", () => {
  test("positive scrollY scrolls down (negative v, this project's convention)", () => {
    expect(scrollToWheel(0, 100)).toEqual({ v: -1, h: 0 });
  });

  test("negative scrollY scrolls up (positive v)", () => {
    expect(scrollToWheel(0, -300)).toEqual({ v: 3, h: 0 });
  });

  test("horizontal axis", () => {
    expect(scrollToWheel(200, 0)).toEqual({ v: 0, h: 2 });
  });

  test("small nonzero delta floors to one detent", () => {
    expect(scrollToWheel(0, 10)).toEqual({ v: -1, h: 0 });
  });

  test("zero delta yields zero (no wheel event)", () => {
    expect(scrollToWheel(0, 0)).toEqual({ v: 0, h: 0 });
  });
});
