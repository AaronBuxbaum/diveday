import * as sdk from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import { SENTRY_DSN } from "@/features/platform/sentry-dsn";
import * as fake from "@/test/fake-sentry";

describe("the fake Sentry", () => {
  it("is what @sentry/nextjs and the DSN module export", () => {
    expect(sdk.captureException).toBe(fake.captureException);
    expect(sdk.captureCheckIn).toBe(fake.captureCheckIn);
    expect(sdk.captureMessage).toBe(fake.captureMessage);
    expect(sdk.init).toBe(fake.init);
    expect(SENTRY_DSN).toBe(fake.SENTRY_TEST_DSN);
    expect(sdk.captureCheckIn({ monitorSlug: "m", status: "ok" })).toBe("check-in-id");
  });

  it("records a call, and the next test starts with none and the default check-in id", () => {
    fake.captureException(new Error("x"));
    fake.captureCheckIn.mockReturnValue("other");
    expect(fake.captureException).toHaveBeenCalledTimes(1);
  });

  it("starts the next test with no calls and the default answer", () => {
    expect(fake.captureException).not.toHaveBeenCalled();
    expect(fake.captureCheckIn({ monitorSlug: "m", status: "ok" })).toBe("check-in-id");
  });
});
