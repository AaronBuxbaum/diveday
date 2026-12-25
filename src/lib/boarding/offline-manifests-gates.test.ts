import { describe, expect, it } from "vitest";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { offlineManifestViewerPersonId } from "./offline-manifest-identity";
import { refusedOfflineArrival } from "./offline-manifest-latest-records";
import { canRecordOfflineStatus, type OfflineArrivalEvent } from "./offline-manifests";

function arrival(overrides: Partial<OfflineArrivalEvent> = {}): OfflineArrivalEvent {
  return {
    clientEventId: "arrival-1",
    snapshotId: "snapshot-1",
    snapshotSavedAt: "2026-07-20T11:00:00.000Z",
    tripId: "trip-1",
    bookingId: "ready",
    status: "arrived",
    occurredAt: "2026-07-20T11:30:00.000Z",
    syncStatus: "pending",
    ...overrides,
  };
}

describe("offline manifest gates", () => {
  it("keeps a refusal behind an older tap, and says refused even with no reason given", () => {
    const refused = arrival({ clientEventId: "a", syncStatus: "rejected" });
    const older = arrival({ clientEventId: "b", occurredAt: "2026-07-20T11:00:00.000Z" });
    expect(refusedOfflineArrival("ready", [refused, older])).toEqual({
      clientEventId: "a",
      reason: "",
    });
  });

  it("lets a physical-presence-only reader record a dock boarding and nothing else", () => {
    const saved = snapshot();
    expect(canRecordOfflineStatus(saved, "ready", "boarded", "departure", true)).toBe(true);
    expect(canRecordOfflineStatus(saved, "ready", "not_boarded", "departure", true)).toBe(false);
    expect(canRecordOfflineStatus(saved, "ready", "boarded", "after_dive_1", true)).toBe(false);
  });

  it("reads no viewer out of an empty or malformed upcoming body", () => {
    expect(offlineManifestViewerPersonId(null)).toBeNull();
    expect(offlineManifestViewerPersonId({ viewer: { personId: "" } })).toBeNull();
    expect(offlineManifestViewerPersonId({ viewer: { personId: "p-dana" } })).toBe("p-dana");
  });
});
