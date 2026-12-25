import { describe, expect, it } from "vitest";
import {
  anOfflineChecklistEvent,
  anOfflineManifestEnvelope,
  anOfflineRollCallEvent,
} from "@/test/offline-manifest";
import {
  heldOfflineRollCallNotes,
  type OfflineArrivalEvent,
  offlineNetworkWorkCount,
  pendingOfflineEventCount,
  rejectedOfflineEventCount,
  sendableOfflineEventCount,
  sendableOfflineRollCallEvents,
} from "./offline-manifests";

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
      events: [],
      checklistEvents: [],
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
    const tick = anOfflineChecklistEvent({ clientEventId: "tick-1", reviewRequired: false });
    const held = anOfflineChecklistEvent({ clientEventId: "tick-2", reviewRequired: true });
    expect(
      sendableOfflineEventCount({ events: [], checklistEvents: [tick, held], arrivalEvents: [] }),
    ).toBe(1);
  });
});

/** Each queue holds a different number, so a queue left out or subtracted shows. */
describe("the counts over a boat's three queues", () => {
  const marks = [
    anOfflineRollCallEvent({ clientEventId: "Sent", syncStatus: "applied" }),
    anOfflineRollCallEvent({ clientEventId: "refused", syncStatus: "rejected" }),
    anOfflineRollCallEvent({ clientEventId: "Waiting", note: "at the ladder" }),
    anOfflineRollCallEvent({ clientEventId: "Held", reviewRequired: true, note: "not seen" }),
    anOfflineRollCallEvent({
      clientEventId: "Answered",
      reviewRequired: true,
      reviewResolution: "confirmed",
      note: "  ",
    }),
    anOfflineRollCallEvent({ clientEventId: "held-too", reviewRequired: true }),
    anOfflineRollCallEvent({ clientEventId: "after-held", retractsClientEventId: "held" }),
  ];
  const ticks = [
    anOfflineChecklistEvent({ clientEventId: "t1" }),
    anOfflineChecklistEvent({ clientEventId: "t2" }),
    anOfflineChecklistEvent({ clientEventId: "t3", syncStatus: "rejected" }),
    anOfflineChecklistEvent({ clientEventId: "t4", syncStatus: "applied", reviewRequired: true }),
    anOfflineChecklistEvent({ clientEventId: "t5", reviewRequired: true }),
    anOfflineChecklistEvent({ clientEventId: "t6", reviewRequired: true }),
  ];
  const envelope = anOfflineManifestEnvelope({
    events: marks,
    checklistEvents: ticks,
    arrivalEvents: [
      arrival(),
      arrival({ clientEventId: "a2" }),
      arrival({ clientEventId: "a3" }),
      arrival({ clientEventId: "a4", syncStatus: "rejected" }),
    ],
  });

  it("sends only the waiting marks that depend on nothing held", () => {
    expect(sendableOfflineRollCallEvents(marks).map((event) => event.clientEventId)).toEqual([
      "Waiting",
    ]);
    expect(sendableOfflineEventCount(envelope)).toBe(1 + 2 + 3);
  });

  it("still asks about a held mark's note, and counts that as work", () => {
    expect(heldOfflineRollCallNotes(marks).map((event) => event.clientEventId)).toEqual(["Held"]);
    expect(offlineNetworkWorkCount(envelope)).toBe(1 + 2 + 3 + 1);
  });

  it("counts every tap that never reached the shop, held ones included", () => {
    expect(pendingOfflineEventCount(envelope)).toBe(5 + 4 + 3);
  });

  it("counts refusals and unanswered reviews as waiting to be read", () => {
    expect(rejectedOfflineEventCount(envelope)).toBe(3 + 2 + 2);
  });
});
