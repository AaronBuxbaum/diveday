import { beforeEach, vi } from "vitest";

import type * as RateLimit from "@/lib/platform/rate-limit";

function allowed() {
  return { allowed: true, retryAfterMs: 0 };
}

export const checkRateLimit = vi.fn<typeof RateLimit.checkRateLimit>(async () => allowed());
export const checkRateLimitFailClosed = vi.fn<typeof RateLimit.checkRateLimitFailClosed>(async () =>
  allowed(),
);
export const refundRateLimit = vi.fn<typeof RateLimit.refundRateLimit>(async () => {});

export function refuseRateLimit(retryAfterMs = 1000) {
  const refused = async () => ({ allowed: false, retryAfterMs });
  checkRateLimit.mockImplementation(refused);
  checkRateLimitFailClosed.mockImplementation(refused);
}

vi.mock("@/lib/platform/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof RateLimit>()),
  checkRateLimit,
  checkRateLimitFailClosed,
  refundRateLimit,
}));

beforeEach(() => {
  checkRateLimit.mockReset().mockImplementation(async () => allowed());
  checkRateLimitFailClosed.mockReset().mockImplementation(async () => allowed());
  refundRateLimit.mockReset().mockImplementation(async () => {});
});
