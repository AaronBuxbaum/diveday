import { describe, expect, it } from "vitest";
import {
  checkRateLimit,
  checkRateLimitFailClosed,
  RATE_LIMITS,
  rateLimitKey,
} from "@/lib/platform/rate-limit";
import { checkRateLimit as fakeCheck, refuseRateLimit } from "@/test/fake-rate-limit";

const config = RATE_LIMITS.capabilityAction;

describe("the fake rate limiter", () => {
  it("is what the platform module hands out, and allows by default", async () => {
    expect(checkRateLimit).toBe(fakeCheck);
    expect(await checkRateLimit("k", config)).toEqual({ allowed: true, retryAfterMs: 0 });
    expect(await checkRateLimitFailClosed("k", config)).toEqual({ allowed: true, retryAfterMs: 0 });
    expect(fakeCheck).toHaveBeenCalledWith("k", config);
  });

  it("refuses on request, for both limiters", async () => {
    refuseRateLimit(2500);
    expect(await checkRateLimit("k", config)).toEqual({ allowed: false, retryAfterMs: 2500 });
    expect(await checkRateLimitFailClosed("k", config)).toEqual({
      allowed: false,
      retryAfterMs: 2500,
    });
  });

  it("goes back to allowing, with no calls remembered, before the next test", async () => {
    expect(fakeCheck).not.toHaveBeenCalled();
    expect((await checkRateLimit("k", config)).allowed).toBe(true);
  });

  it("keeps the rest of the module real", () => {
    expect(rateLimitKey("a", "b")).toMatch(/^[0-9a-f]+$/);
  });
});
