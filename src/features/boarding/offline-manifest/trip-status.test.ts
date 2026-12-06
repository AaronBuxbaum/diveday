import { describe, expect, it } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { initialTripStatusMessage } from "./trip-status";

const t = offlineManifestTranslator("en-US");

describe("initialTripStatusMessage", () => {
  it("says whether this trip has a saved copy when nothing was lost", () => {
    expect(initialTripStatusMessage("", true, t)).toBe(t("shared.offlineManifest.reconcile.ready"));
    expect(initialTripStatusMessage("", false, t)).toBe(
      t("shared.offlineManifest.reconcile.noneForTrip"),
    );
    expect(t("shared.offlineManifest.reconcile.ready")).not.toBe("");
  });

  it("says nothing while the loss check is pending or a loss is already being shown", () => {
    expect(initialTripStatusMessage(null, true, t)).toBe("");
    expect(initialTripStatusMessage("A note was lost.", true, t)).toBe("");
  });
});
