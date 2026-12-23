import "@/test/fake-rate-limit";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/fake-request-ip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import "@/test/harness";

vi.mock("@/features/messages/unsubscribe", () => ({ unsubscribeByToken: vi.fn() }));

import { unsubscribeByToken } from "@/features/messages/unsubscribe";
import { checkRateLimit } from "@/lib/platform/rate-limit";
import { instance } from "@/test/narrow";
import { confirmUnsubscribe } from "./actions";

async function landing(): Promise<string> {
  try {
    await confirmUnsubscribe("tok");
  } catch (error) {
    return instance(error, Error).message.replace("REDIRECT:", "");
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
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});
