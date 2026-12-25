import { describe, expect, it } from "vitest";
import { t } from "./diver-roll-call.test-support";
import { catchUpStripView, offlineManifestManagerCopy } from "./manifest-copy";

describe("the manifest's copy builders", () => {
  it("draws no catch-up for somebody who has never worked the departure", () => {
    expect(catchUpStripView({ mark: null, events: [] }, "en-US", "UTC", t)).toBeNull();
    const view = catchUpStripView(
      { mark: { seq: 1, at: new Date("2026-09-11T12:05:00.000Z") }, events: [] },
      "en-US",
      "UTC",
      t,
    );
    expect(view?.dismissLabel).toBe(t("manifest.catchUp.dismiss"));
    expect(view?.sentences).toEqual([]);
  });

  it("resolves every word the offline copy needs", () => {
    expect(offlineManifestManagerCopy(t).groupHeading).toBe(t("manifest.onThisPhone"));
  });
});
