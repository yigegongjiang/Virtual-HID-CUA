import { describe, expect, test } from "bun:test";

import { corsHeaders } from "./serve.ts";

describe("corsHeaders", () => {
  test("keeps loopback server reachable from any dashboard origin", () => {
    expect(corsHeaders()).toEqual({ "Access-Control-Allow-Origin": "*" });
  });
});
