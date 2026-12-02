import { describe, expect, test } from "bun:test";

import { createServerFetch } from "./serve.ts";

const cfg = { name: "test", version: "0", repo: "test/test" };
const token = "fixture-only-000000000000000000000000";
const origin = "https://dashboard.example";
const app = createServerFetch(cfg, token, origin);
const url = "http://127.0.0.1:8765";

describe("serve request boundary", () => {
  test("requires a configured token", () => {
    expect(() => createServerFetch(cfg, "")).toThrow("VHIDIO_SERVER_TOKEN");
  });

  test("requires authorization before parsing or running a request", async () => {
    for (const [method, path] of [["GET", "/health"], ["POST", "/run"], ["POST", "/stop"]]) {
      const response = await app(new Request(url + path, { method }));
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
    }
  });

  test("limits CORS and preflight to the configured dashboard", async () => {
    const denied = await app(new Request(url + "/run", { method: "OPTIONS", headers: { Origin: "https://other.example" } }));
    expect(denied.status).toBe(403);
    expect(denied.headers.has("Access-Control-Allow-Origin")).toBe(false);
    const preflight = await app(new Request(url + "/run", { method: "OPTIONS", headers: { Origin: origin } }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
  });

  test("handles ordinary invalid JSON after authorization without starting a run", async () => {
    const response = await app(new Request(url + "/run", {
      method: "POST",
      headers: { Origin: origin, Authorization: `Bearer ${token}` },
      body: "null",
    }));
    expect(response.status).toBe(400);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(await response.json()).toEqual({ error: "invalid JSON body" });
  });
});
