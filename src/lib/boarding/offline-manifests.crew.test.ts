import { describe, expect, it } from "vitest";
import { withSavedMark } from "@/test/saved-roll-call-evidence";
import { crewSnapshot, snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import {
  latestOfflineCrewRollCall,
  latestOfflineRollCall,
} from "./offline-manifest-latest-records";
import {
  canRecordOfflineCrewStatus,
  canRecordOfflineStatus,
  offlineRollCallSubject,
} from "./offline-manifests";

/**
 * The crew half of the head count, with the radio off (H-20260814-where-diveday-sit-between). Everything here
 * is written against one failure direction: **offline reading "closed" while
 * online says otherwise** — a checkpoint that looks finished while somebody is
 * still in the water. Every refusal below holds the checkpoint open; none of
 * them closes it.
 */
describe("the dock copy carries what the crew observed", () => {
  /**
   * ADR 20260828-a-missing-diver-gets-a-sentence. The device could write a note
   * before it could read one: the snapshot never carried the column, so a crew
   * member offshore met an empty box on an alarmed row and wrote the same
   * observation twice while the live manifest and the departure log showed the
   * first one.
   */
  const alarmWithNote = (note: string) => ({
    clientEventId: "event-missing",
    snapshotId: "snapshot-1",
    snapshotSavedAt: "2026-07-20T11:00:00.000Z",
    tripId: "trip-1",
    bookingId: "ready",
    checkpoint: "after_dive_1" as const,
    status: "not_boarded" as const,
    note,
    occurredAt: "2026-07-20T14:00:00.000Z",
    syncStatus: "pending" as const,
  });

  it("shows a sentence this device queued", () => {
    const saved = snapshot();
    const result = latestOfflineRollCall(
      saved,
      [alarmWithNote("Surfaced 200 m north, picked up by Reef Runner at 14:31.")],
      "ready",
      "after_dive_1",
    );
    expect(result?.note).toBe("Surfaced 200 m north, picked up by Reef Runner at 14:31.");
  });

  it("shows a sentence the snapshot brought back from the server", () => {
    const saved = snapshot();
    const afterDive = saved.manifests.find((entry) => entry.checkpoint === "after_dive_1");
    const diver = afterDive?.divers.find((entry) => entry.bookingId === "ready");
    if (!diver) throw new Error("fixture diver missing");
    diver.rollCall = {
      state: "not_boarded",
      occurredAt: "2026-07-20T14:00:00.000Z",
      recordedByName: "Captain Sol",
      note: "Left early, signed out with Marisol at the dock.",
    };
    withSavedMark(diver);
    const result = latestOfflineRollCall(saved, [], "ready", "after_dive_1");
    expect(result?.note).toBe("Left early, signed out with Marisol at the dock.");
  });

  it("reads a snapshot written before the field as simply having none", () => {
    // Additive, so no `OFFLINE_MANIFEST_RECORD_VERSION` bump is owed — and a
    // bump is a purge of every roll call a captain has queued and not synced.
    const saved = snapshot();
    const afterDive = saved.manifests.find((entry) => entry.checkpoint === "after_dive_1");
    const diver = afterDive?.divers.find((entry) => entry.bookingId === "ready");
    if (!diver) throw new Error("fixture diver missing");
    diver.rollCall = {
      state: "not_boarded",
      occurredAt: "2026-07-20T14:00:00.000Z",
      recordedByName: "Captain Sol",
    };
    withSavedMark(diver);
    expect(latestOfflineRollCall(saved, [], "ready", "after_dive_1")?.note).toBeNull();
  });
});

describe("offline crew roll call", () => {
  it("refuses an empty crew id rather than matching anyone", () => {
    const saved = crewSnapshot();
    expect(canRecordOfflineCrewStatus(saved, "", "not_boarded", "after_dive_1")).toBe(false);
  });

  it("boards a crew member at departure with no readiness question asked", () => {
    const saved = crewSnapshot();
    // The diver beside them can be refused at the dock for a pending waiver;
    // a divemaster has no waiver, no payment and no card to check, and
    // `recordCrewRollCall` has no readiness gate either.
    expect(canRecordOfflineCrewStatus(saved, "crew-dana", "boarded", "departure")).toBe(true);
    expect(canRecordOfflineStatus(saved, "blocked", "boarded", "departure")).toBe(false);
  });

  it("never lets an unknown person id be recorded, in either direction", () => {
    const saved = crewSnapshot();
    // No name behind the id, so the event would be a claim about nobody.
    expect(canRecordOfflineCrewStatus(saved, "crew-nobody", "boarded", "departure")).toBe(false);
    expect(canRecordOfflineCrewStatus(saved, "crew-nobody", "not_boarded", "after_dive_1")).toBe(
      false,
    );
    // A booking id is not a person id and must not cross over.
    expect(canRecordOfflineCrewStatus(saved, "ready", "not_boarded", "after_dive_1")).toBe(false);
  });

  it("refuses to board at a checkpoint the snapshot has no manifest for, but never refuses the alarm", () => {
    const saved = crewSnapshot();
    // Same asymmetry the diver path has, and for the same reason: after a
    // numbered dive `not_boarded` means *this person did not come back*, and a
    // gap in the saved copy's contents never makes that less true or gives the
    // deck a reason to stay quiet.
    expect(canRecordOfflineCrewStatus(saved, "crew-sal", "boarded", "after_dive_3")).toBe(false);
    expect(canRecordOfflineCrewStatus(saved, "crew-sal", "not_boarded", "after_dive_3")).toBe(true);
    // Still nobody, though.
    expect(canRecordOfflineCrewStatus(saved, "crew-nobody", "not_boarded", "after_dive_3")).toBe(
      false,
    );
  });

  it("reads a crew member's own device events, and never a diver's", () => {
    const saved = crewSnapshot();
    const events = [
      {
        clientEventId: "event-crew",
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        crewPersonId: "crew-dana",
        checkpoint: "after_dive_1" as const,
        status: "not_boarded" as const,
        note: null,
        occurredAt: "2026-07-20T14:05:00.000Z",
        syncStatus: "pending" as const,
      },
      {
        clientEventId: "event-diver",
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        bookingId: "ready",
        checkpoint: "after_dive_1" as const,
        status: "boarded" as const,
        note: null,
        occurredAt: "2026-07-20T14:06:00.000Z",
        syncStatus: "pending" as const,
      },
    ];
    expect(latestOfflineCrewRollCall(saved, events, "crew-dana", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T14:05:00.000Z",
      pending: true,
      implied: false,
      local: true,
      clientEventId: "event-crew",
    });
    // The other crew member has said nothing — absence is awaiting, which is
    // what keeps the checkpoint open.
    expect(latestOfflineCrewRollCall(saved, events, "crew-sal", "after_dive_1")).toBeUndefined();
    // And the two subject spaces do not leak into one another.
    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_1")?.state).toBe("boarded");
    expect(latestOfflineCrewRollCall(saved, events, "ready", "after_dive_1")).toBeUndefined();
  });

  it("falls back to the saved result, not a superseded local event, when the latest crew attempt was rejected", () => {
    const saved = crewSnapshot();
    const afterDive1 = saved.manifests.find((manifest) => manifest.checkpoint === "after_dive_1");
    const dana = afterDive1?.crew.find((member) => member.id === "crew-dana");
    if (!dana) throw new Error("fixture lost a crew member");
    dana.rollCall = {
      state: "not_boarded",
      occurredAt: "2026-07-20T14:30:00.000Z",
      recordedByName: "Sal Ortiz",
    };
    withSavedMark(dana);
    const event = {
      clientEventId: "event-crew",
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      crewPersonId: "crew-dana",
      checkpoint: "after_dive_1" as const,
      status: "boarded" as const,
      note: null,
      occurredAt: "2026-07-20T14:05:00.000Z",
      syncStatus: "rejected" as const,
    };
    // The server knows something this device does not, so the rejected
    // "boarded" must not keep reading aboard beside a divemaster the live page
    // says did not come back.
    expect(latestOfflineCrewRollCall(saved, [event], "crew-dana", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T14:30:00.000Z",
      implied: false,
      recordedByName: "Sal Ortiz",
    });
  });

  // The crew half of the asymmetry, and it is the same rule read through the
  // same helper: a rejected correction may not demote a divemaster who a
  // non-rejected local event says did not come back — here the snapshot holds
  // nothing for her, which is exactly when the old fallback went quiet.
  it("keeps a crew member's not-back-aboard on screen when the correction is rejected", () => {
    const saved = crewSnapshot();
    const events = [
      {
        clientEventId: "event-crew-missing",
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        crewPersonId: "crew-dana",
        checkpoint: "after_dive_1" as const,
        status: "not_boarded" as const,
        note: null,
        occurredAt: "2026-07-20T14:05:00.000Z",
        syncStatus: "applied" as const,
      },
      {
        clientEventId: "event-crew-correction",
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        crewPersonId: "crew-dana",
        checkpoint: "after_dive_1" as const,
        status: "boarded" as const,
        note: null,
        occurredAt: "2026-07-20T14:06:00.000Z",
        syncStatus: "rejected" as const,
      },
    ];
    expect(latestOfflineCrewRollCall(saved, events, "crew-dana", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T14:05:00.000Z",
      pending: false,
      implied: false,
      local: true,
      // The rescued mark, so the crew half names its target exactly as the
      // diver half does.
      clientEventId: "event-crew-missing",
    });
  });

  it("carries a crew member's dock not-boarded forward, and lets a retraction undo it", () => {
    const saved = crewSnapshot();
    const ashore = {
      clientEventId: "event-crew-dock",
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      crewPersonId: "crew-dana",
      checkpoint: "departure" as const,
      status: "not_boarded" as const,
      note: null,
      occurredAt: "2026-07-20T11:30:00.000Z",
      syncStatus: "applied" as const,
    };
    expect(latestOfflineCrewRollCall(saved, [ashore], "crew-dana", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T11:30:00.000Z",
      pending: false,
      implied: true,
      local: true,
      clientEventId: "event-crew-dock",
    });
    const retraction = {
      ...ashore,
      clientEventId: "event-crew-retraction",
      retractsClientEventId: ashore.clientEventId,
      observedEvidenceIds: ["client:event-crew-dock"],
      status: "cleared" as const,
      occurredAt: "2026-07-20T11:31:00.000Z",
      syncStatus: "pending" as const,
    };
    // The whole chain reverts: nothing was said at the dock after all, so
    // nothing carries, and every later checkpoint reads awaiting again.
    expect(
      latestOfflineCrewRollCall(saved, [ashore, retraction], "crew-dana", "departure"),
    ).toBeUndefined();
    expect(
      latestOfflineCrewRollCall(saved, [ashore, retraction], "crew-dana", "after_dive_1"),
    ).toBeUndefined();
    expect(canRecordOfflineCrewStatus(saved, "crew-dana", "cleared", "after_dive_1")).toBe(true);
    expect(canRecordOfflineCrewStatus(saved, "nobody", "cleared", "after_dive_1")).toBe(false);
  });

  it("keeps an observed crew correction at an equal clock regardless of transport order", () => {
    const saved = crewSnapshot();
    const base = {
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      crewPersonId: "crew-dana",
      checkpoint: "after_dive_1" as const,
      note: null,
      // The correction and the mistake are indistinguishable by time.
      occurredAt: "2026-07-20T14:05:00.000Z",
      syncStatus: "pending" as const,
    };
    // A captain marks the wrong row, sees it, and fixes it in the same
    // millisecond. The screen must show the fix, not the mistake.
    const events = [
      { ...base, clientEventId: "event-mistake", status: "not_boarded" as const },
      {
        ...base,
        clientEventId: "event-correction",
        status: "boarded" as const,
        observedEvidenceIds: ["client:event-mistake"],
      },
    ];

    expect(latestOfflineCrewRollCall(saved, events, "crew-dana", "after_dive_1")?.state).toBe(
      "boarded",
    );
    // Transport order cannot change a correction whose basis was captured at tap.
    expect(
      latestOfflineCrewRollCall(saved, [events[1], events[0]], "crew-dana", "after_dive_1")?.state,
    ).toBe("boarded");
  });

  it("keeps an observed diver correction at an equal clock regardless of transport order", () => {
    const saved = crewSnapshot();
    const base = {
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      bookingId: "ready",
      checkpoint: "after_dive_1" as const,
      note: null,
      occurredAt: "2026-07-20T14:05:00.000Z",
      syncStatus: "pending" as const,
    };
    const events = [
      { ...base, clientEventId: "event-mistake", status: "not_boarded" as const },
      {
        ...base,
        clientEventId: "event-correction",
        status: "boarded" as const,
        observedEvidenceIds: ["client:event-mistake"],
      },
    ];

    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_1")?.state).toBe("boarded");
    expect(
      latestOfflineRollCall(saved, [events[1], events[0]], "ready", "after_dive_1")?.state,
    ).toBe("boarded");
  });

  it("follows three explicitly observed corrections at the same clock", () => {
    const saved = crewSnapshot();
    const base = {
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      crewPersonId: "crew-dana",
      checkpoint: "after_dive_1" as const,
      note: null,
      occurredAt: "2026-07-20T14:05:00.000Z",
      syncStatus: "pending" as const,
    };
    // Each correction explicitly names the preceding rendered statement.
    const events = [
      { ...base, clientEventId: "event-1", status: "not_boarded" as const },
      {
        ...base,
        clientEventId: "event-2",
        status: "boarded" as const,
        observedEvidenceIds: ["client:event-1"],
      },
      {
        ...base,
        clientEventId: "event-3",
        status: "not_boarded" as const,
        observedEvidenceIds: ["client:event-2"],
      },
    ];

    expect(latestOfflineCrewRollCall(saved, events, "crew-dana", "after_dive_1")?.state).toBe(
      "not_boarded",
    );
    expect(
      latestOfflineCrewRollCall(saved, events.slice(0, 2), "crew-dana", "after_dive_1")?.state,
    ).toBe("boarded");
  });

  /*
   * A stored event naming BOTH a booking and a crew person is refused on the
   * way in twice over — by `appendOfflineRollCall` and by the sync route's
   * schema — but a record already in IndexedDB is a cast, not a parse, and
   * neither of those can vouch for what is already on the device. Matching on
   * one field alone would let a single such event be counted by both readers:
   * one tap, two people marked.
   */
  it("counts an event naming both subjects for neither of them", () => {
    const saved = crewSnapshot();
    const confused = {
      clientEventId: "event-both",
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      bookingId: "ready",
      crewPersonId: "crew-dana",
      checkpoint: "after_dive_1" as const,
      status: "boarded" as const,
      note: null,
      occurredAt: "2026-07-20T14:05:00.000Z",
      syncStatus: "pending" as const,
    };

    expect(
      latestOfflineCrewRollCall(saved, [confused], "crew-dana", "after_dive_1"),
    ).toBeUndefined();
    expect(latestOfflineRollCall(saved, [confused], "ready", "after_dive_1")).toBeUndefined();
  });

  it("keeps opposed opaque evidence conflicted regardless of clocks or queue position", () => {
    const saved = crewSnapshot();
    const base = {
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      crewPersonId: "crew-dana",
      checkpoint: "after_dive_1" as const,
      note: null,
      syncStatus: "pending" as const,
    };
    // Independent opaque statements establish no observation in either order.
    const events = [
      {
        ...base,
        clientEventId: "event-newer",
        status: "boarded" as const,
        occurredAt: "2026-07-20T14:09:00.000Z",
      },
      {
        ...base,
        clientEventId: "event-older",
        status: "not_boarded" as const,
        occurredAt: "2026-07-20T14:05:00.000Z",
      },
    ];

    expect(latestOfflineCrewRollCall(saved, events, "crew-dana", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T14:05:00.000Z",
      pending: true,
      implied: false,
      local: false,
      evidenceConflict: true,
      clientEventId: undefined,
    });
    expect(
      latestOfflineCrewRollCall(saved, [...events].reverse(), "crew-dana", "after_dive_1"),
    ).toMatchObject({ state: "not_boarded", evidenceConflict: true });
  });

  it("attributes an event to exactly one subject, and refuses to guess", () => {
    expect(offlineRollCallSubject({ bookingId: "booking-1" })).toEqual({
      kind: "diver",
      bookingId: "booking-1",
    });
    expect(offlineRollCallSubject({ crewPersonId: "crew-dana" })).toEqual({
      kind: "crew",
      crewPersonId: "crew-dana",
    });
    // Neither is a claim about nobody; both is a claim two recorders cannot
    // both honour. Different mistakes, same safe answer.
    expect(offlineRollCallSubject({})).toBeNull();
    expect(
      offlineRollCallSubject({ bookingId: "booking-1", crewPersonId: "crew-dana" }),
    ).toBeNull();
    // An empty string is not a subject either — that is what a widened type
    // plus a hand-built object can produce.
    expect(offlineRollCallSubject({ bookingId: "" })).toBeNull();
  });
});
