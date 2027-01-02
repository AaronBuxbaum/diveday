import { describe, expect, it } from "vitest";
import { trackEvent } from "@/lib/platform/analytics";
import { trackEvent as fakeTrackEvent } from "@/test/fake-analytics";

describe("the fake analytics", () => {
  it("is what the platform module exports, and records the event", () => {
    expect(trackEvent).toBe(fakeTrackEvent);
    trackEvent({ name: "blockers_surfaced", count: 1, urgent: 0 });
    expect(fakeTrackEvent).toHaveBeenCalledWith({ name: "blockers_surfaced", count: 1, urgent: 0 });
  });

  it("starts the next test with no calls", () => {
    expect(fakeTrackEvent).not.toHaveBeenCalled();
  });
});
