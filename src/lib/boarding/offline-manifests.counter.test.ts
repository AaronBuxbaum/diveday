import { describe, expect, it } from "vitest";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import {
  latestOfflineArrival,
  offlineCounterIsOver,
  refusedOfflineArrival,
} from "./offline-manifest-latest-records";
import {
  canRecordOfflineArrival,
  type OfflineArrivalEvent,
  pendingOfflineEventCount,
  rejectedOfflineEventCount,
} from "./offline-manifests";

/**
 * The counter's own reader (ADR 20260907-the-counter-survives-offline). It is
 * deliberately the simplest of the three on this surface: no checkpoint, no
 * carry-forward, no rejection rescue — nothing recorded here is the record of
 * a diver who did not come back.
 */
describe("the counter, offline", () => {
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

  it("records against a seat this copy knows, and refuses one it has never heard of", () => {
    const saved = snapshot();
    expect(canRecordOfflineArrival(saved, "ready")).toBe(true);
    expect(canRecordOfflineArrival(saved, "blocked")).toBe(true);
    expect(canRecordOfflineArrival(saved, "not-on-this-boat")).toBe(false);
  });

  it("reads a queued tap ahead of the saved copy, and marks it as this device's own", () => {
    const saved = snapshot();
    expect(latestOfflineArrival(saved, "ready", [])).toBeUndefined();
    expect(latestOfflineArrival(saved, "ready", [arrival()])).toEqual({
      state: "arrived",
      pending: true,
      local: true,
      clientEventId: "arrival-1",
    });
  });

  it("reads the saved copy when nothing was tapped here", () => {
    const saved = snapshot();
    for (const manifest of saved.manifests) {
      const diver = manifest.divers.find((entry) => entry.bookingId === "ready");
      if (diver) diver.checkedIn = true;
    }
    expect(latestOfflineArrival(saved, "ready", [])).toEqual({
      state: "arrived",
      pending: false,
      local: false,
    });
  });

  /**
   * The collapse: an undo must not fall through to the saved copy's own stale
   * "checked in", which would hand the mark straight back to whoever just
   * tapped it off. The same rule the checklist and roll call both follow.
   */
  it("does not fall back to the saved copy behind a queued undo", () => {
    const saved = snapshot();
    for (const manifest of saved.manifests) {
      const diver = manifest.divers.find((entry) => entry.bookingId === "ready");
      if (diver) diver.checkedIn = true;
    }
    const events = [
      arrival({ clientEventId: "a", occurredAt: "2026-07-20T11:30:00.000Z" }),
      arrival({
        clientEventId: "b",
        status: "cleared",
        retractsClientEventId: "a",
        occurredAt: "2026-07-20T11:31:00.000Z",
      }),
    ];
    expect(latestOfflineArrival(saved, "ready", events)).toBeUndefined();
  });

  /**
   * **The refusal a device must not swallow.** `latestOfflineArrival` drops a
   * rejected event, which is right, and on its own leaves a reverted row
   * indistinguishable from a tap the tablet never registered — so the reason is
   * read back separately and shown beside the person.
   */
  it("keeps a refused tap's reason, and forgets it once the seat has moved on", () => {
    const refused = arrival({
      clientEventId: "a",
      syncStatus: "rejected",
      rejectionReason: "not_ready",
    });
    expect(refusedOfflineArrival("ready", [refused])).toEqual({
      clientEventId: "a",
      reason: "not_ready",
    });
    // The reading itself still falls back, which is what keeps "Checked in"
    // off a seat the counter refused.
    expect(latestOfflineArrival(snapshot(), "ready", [refused])).toBeUndefined();

    // A later tap means the staffer has already acted; a stale refusal
    // shouting under a settled row is its own kind of lie.
    const since = arrival({ clientEventId: "b", occurredAt: "2026-07-20T11:35:00.000Z" });
    expect(refusedOfflineArrival("ready", [refused, since])).toBeUndefined();
    // And it never speaks for somebody else's seat.
    expect(refusedOfflineArrival("blocked", [refused])).toBeUndefined();
  });

  /**
   * An hour past the scheduled departure the desk is done. It reads the shared
   * `hasSailed` rather than comparing the clock here, so AGENTS.md's
   * late-arrival buffer keeps one spelling.
   */
  it("stands the counter down an hour after the departure time, not at it", () => {
    const departure = { trip: { startsAt: "2026-07-21T13:00:00.000Z" } };
    const at = (iso: string) => offlineCounterIsOver(departure, new Date(iso));
    expect(at("2026-07-21T12:00:00.000Z")).toBe(false);
    expect(at("2026-07-21T13:30:00.000Z")).toBe(false);
    expect(at("2026-07-21T13:59:59.000Z")).toBe(false);
    expect(at("2026-07-21T14:00:00.000Z")).toBe(true);
  });

  /**
   * The e2e fleet freezes the clock, so two taps on one seat share a
   * timestamp and the tie is the normal case rather than the exotic one. The
   * later-queued tap wins, which is the direction the server applies a batch
   * in — the two must not break the tie in opposite directions.
   */
  it("breaks a shared timestamp on queue order, the way the server does", () => {
    const saved = snapshot();
    const at = "2026-07-20T11:30:00.000Z";
    expect(
      latestOfflineArrival(saved, "ready", [
        arrival({ clientEventId: "a", status: "cleared", occurredAt: at }),
        arrival({ clientEventId: "b", occurredAt: at }),
      ]),
    ).toMatchObject({ state: "arrived", clientEventId: "b" });
    expect(
      latestOfflineArrival(saved, "ready", [
        arrival({ clientEventId: "a", occurredAt: at }),
        arrival({ clientEventId: "b", status: "cleared", occurredAt: at }),
      ]),
    ).toBeUndefined();
  });

  /**
   * A refused tap must not keep standing on screen. The one reason the server
   * refuses an arrival is that readiness stopped clearing the diver between
   * the tap and the sync — and a row still reading "Checked in" then tells a
   * staffer somebody is through a counter that refused them.
   */
  it("stops showing an arrival the server refused, in both directions", () => {
    const saved = snapshot();
    expect(
      latestOfflineArrival(saved, "ready", [
        arrival({ syncStatus: "rejected", rejectionReason: "not_ready" }),
      ]),
    ).toBeUndefined();

    // A refused undo leaves the arrival it failed to take back standing, which
    // is what DiveDay holds.
    expect(
      latestOfflineArrival(saved, "ready", [
        arrival({ clientEventId: "a", occurredAt: "2026-07-20T11:30:00.000Z" }),
        arrival({
          clientEventId: "b",
          status: "cleared",
          retractsClientEventId: "a",
          occurredAt: "2026-07-20T11:31:00.000Z",
          syncStatus: "rejected",
          rejectionReason: "retraction_superseded",
        }),
      ]),
    ).toMatchObject({ state: "arrived", clientEventId: "a" });
  });

  it("never lets one seat's queue answer for another", () => {
    const saved = snapshot();
    expect(latestOfflineArrival(saved, "blocked", [arrival()])).toBeUndefined();
  });

  /**
   * The count that decides whether an expired copy is kept, whether the
   * cross-shop purge may delete it, and whether the worker's background flush
   * has anything to do. A queue it cannot see is evidence the other two throw
   * away, so it counts all three.
   */
  it("counts every queue's unsent work, not roll call's alone", () => {
    const envelope = {
      events: [],
      checklistEvents: [],
      arrivalEvents: [arrival(), arrival({ clientEventId: "c", syncStatus: "rejected" as const })],
    };
    expect(pendingOfflineEventCount(envelope)).toBe(1);
    expect(rejectedOfflineEventCount(envelope)).toBe(1);
  });
});
