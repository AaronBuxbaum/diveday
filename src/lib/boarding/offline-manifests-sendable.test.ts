import { describe, expect, it } from "vitest";
import { type OfflineArrivalEvent, sendableOfflineEventCount } from "./offline-manifests";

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

/** What the next sync may send now: a refused or answered tap is never sent again. */
describe("sendableOfflineEventCount", () => {
  it("sends only the counter's taps still waiting, never a rejected or an applied one", () => {
    const envelope = {
      events: [] as never[],
      checklistEvents: [] as never[],
      arrivalEvents: [
        arrival(),
        arrival({ clientEventId: "c", syncStatus: "rejected" }),
        arrival({ clientEventId: "d", syncStatus: "applied" }),
      ],
    };
    expect(sendableOfflineEventCount(envelope)).toBe(1);
    expect(sendableOfflineEventCount({ ...envelope, arrivalEvents: [] })).toBe(0);
  });

  it("holds a checklist tick that needs review, and sends one that does not", () => {
    const tick = {
      clientEventId: "tick-1",
      syncStatus: "pending",
      reviewRequired: false,
    } as never;
    const held = { clientEventId: "tick-2", syncStatus: "pending", reviewRequired: true } as never;
    expect(
      sendableOfflineEventCount({ events: [], checklistEvents: [tick, held], arrivalEvents: [] }),
    ).toBe(1);
  });
});
