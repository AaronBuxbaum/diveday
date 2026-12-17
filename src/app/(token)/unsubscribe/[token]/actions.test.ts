import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import "@/test/harness";

vi.mock("@/features/messages/unsubscribe", () => ({ unsubscribeByToken: vi.fn() }));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: vi.fn(async () => "203.0.113.7") }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/rate-limit")>();
  return { ...actual, checkRateLimit: vi.fn() };
});

import { unsubscribeByToken } from "@/features/messages/unsubscribe";
import { checkRateLimit } from "@/lib/platform/rate-limit";
import { confirmUnsubscribe } from "./actions";

async function landing(): Promise<string> {
  try {
    await confirmUnsubscribe("tok");
  } catch (error) {
    return (error as Error).message.replace("REDIRECT:", "");
  }
  throw new Error("returned without redirecting");
}

describe("confirmUnsubscribe", () => {
  it("says why when the tap is rate limited, and stops nothing", async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false, retryAfterMs: 1000 });
    expect(await landing()).toBe("/unsubscribe/tok?error=rate");
    expect(unsubscribeByToken).not.toHaveBeenCalled();
  });

  it("returns to the bare page after a real unsubscribe", async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, retryAfterMs: 0 });
    expect(await landing()).toBe("/unsubscribe/tok");
    expect(unsubscribeByToken).toHaveBeenCalledOnce();
  });
});

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue({} as never);
});
