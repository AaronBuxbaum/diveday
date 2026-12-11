import { afterEach, describe, expect, it, vi } from "vitest";
import { defineTestRoute, isDoorMadeTestRoute } from "./rules";

function req(authorization?: string): Request {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return new Request("http://localhost/api/test/thing", { method: "POST", headers });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("defineTestRoute", () => {
  it("answers the one refusal without the bearer and never runs the handler", async () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("DIVEDAY_E2E_SECRET", "s3cr3t");
    const handler = vi.fn(async () => new Response("ran"));
    const response = await defineTestRoute(handler)(req("Bearer wrong"));
    expect(handler).not.toHaveBeenCalled();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_available" });
  });

  it("runs the handler with the request once the bearer matches", async () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("DIVEDAY_E2E_SECRET", "s3cr3t");
    const handler = vi.fn(async () => new Response("ran"));
    const request = req("Bearer s3cr3t");
    const response = await defineTestRoute(handler)(request);
    expect(handler).toHaveBeenCalledWith(request);
    expect(await response.text()).toBe("ran");
  });

  it("knows its own handlers from a hand-written one", () => {
    const handwritten = async () => new Response();
    expect(isDoorMadeTestRoute(defineTestRoute(handwritten))).toBe(true);
    expect(isDoorMadeTestRoute(handwritten)).toBe(false);
  });
});
