import { describe, expect, it } from "vitest";
import { crewSnapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import type { OfflineRollCallEvent } from "./offline-manifests";
import type { RollCallCausalContext } from "./roll-call-causality";
import { offlineCausalContext } from "./roll-call-offline-causality";

/**
 * A dock statement the server refused is local uncertainty: it drops the saved evidence it
 * observed or retracted, and keeps the saved evidence it never touched.
 */
describe("offlineCausalContext — a refused dock statement", () => {
  function setup(serverEvidence: RollCallCausalContext["evidence"]) {
    const saved = crewSnapshot();
    const manifest = saved.manifests[0];
    const diver = manifest.divers[0];
    if (!diver) throw new Error("missing fixture diver");
    diver.rollCallContext = {
      meetingDay: 0,
      observedEvidenceIds: serverEvidence.map((item) => item.id),
      conflict: false,
      orderingUnknown: false,
      unknownMeetingDay: false,
      evidence: serverEvidence,
    };
    const subject = { bookingId: diver.bookingId };
    const refused = (fields: Partial<OfflineRollCallEvent>): OfflineRollCallEvent => ({
      clientEventId: crypto.randomUUID(),
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: manifest.trip.id,
      ...subject,
      checkpoint: "departure",
      status: "cleared",
      occurredAt: saved.savedAt,
      note: null,
      meetingDay: 0,
      syncStatus: "rejected",
      ...fields,
    });
    return { saved, subject, refused };
  }

  const server = (id: string, status: "boarded" | "not_boarded") => ({
    id,
    status,
    recordedByName: "Dana Divemaster",
    occurredAt: "2026-08-01T12:30:00.000Z",
    note: null,
    meetingDay: 0,
  });

  it("drops the saved evidence it observed and keeps the rest", () => {
    const { saved, subject, refused } = setup([
      server("server:a", "boarded"),
      server("server:b", "boarded"),
    ]);
    const events = [refused({ observedEvidenceIds: ["server:a"] })];
    const context = offlineCausalContext(saved, events, subject, "departure");
    expect(context.evidence.map((item) => item.id)).toEqual(["server:b"]);
  });

  it("drops what it observed even with somebody else's mark in the same queue", () => {
    const { saved, subject, refused } = setup([
      server("server:a", "boarded"),
      server("server:b", "boarded"),
    ]);
    const events = [
      refused({ observedEvidenceIds: ["server:a"] }),
      refused({ bookingId: "somebody-else", syncStatus: "applied" }),
    ];
    const context = offlineCausalContext(saved, events, subject, "departure");
    expect(context.evidence.map((item) => item.id)).toEqual(["server:b"]);
  });

  it("drops the saved evidence it retracted", () => {
    const mine = crypto.randomUUID();
    const { saved, subject, refused } = setup([
      server(`client:${mine}`, "boarded"),
      server("server:b", "boarded"),
    ]);
    const events = [refused({ retractsClientEventId: mine })];
    const context = offlineCausalContext(saved, events, subject, "departure");
    expect(context.evidence.map((item) => item.id)).toEqual(["server:b"]);
  });

  it("reads a refusal that names no day as today's on a one-day trip", () => {
    const { saved, subject, refused } = setup([server("server:a", "boarded")]);
    const events = [refused({ meetingDay: undefined, observedEvidenceIds: ["server:a"] })];
    expect(offlineCausalContext(saved, events, subject, "departure").evidence).toEqual([]);
  });

  it("lets a refusal of no known day unsettle any day of a longer trip", () => {
    const { saved, subject, refused } = setup([
      { ...server("server:a", "boarded"), meetingDay: 1 },
    ]);
    saved.rollCallDayBoundaries = ["2026-08-02T10:00:00.000Z"];
    saved.selectedRollCallMeetingDay = 1;
    const events = [refused({ meetingDay: undefined, observedEvidenceIds: ["server:a"] })];
    expect(offlineCausalContext(saved, events, subject, "departure").evidence).toEqual([]);
  });

  it("ignores a refusal from another meeting day", () => {
    const { saved, subject, refused } = setup([server("server:a", "boarded")]);
    const events = [refused({ meetingDay: 2, observedEvidenceIds: ["server:a"] })];
    const context = offlineCausalContext(saved, events, subject, "departure");
    expect(context.evidence.map((item) => item.id)).toEqual(["server:a"]);
  });
});

/** After a dive, a refused alarm still stands, but it proves nothing about what it had seen. */
describe("offlineCausalContext after a dive", () => {
  const evidence = (id: string, status: "boarded" | "not_boarded", meetingDay = 0) => ({
    id,
    status,
    recordedByName: "Dana Divemaster",
    occurredAt: "2026-08-01T12:30:00.000Z",
    note: null,
    meetingDay,
  });

  function afterDive(
    saved: RollCallCausalContext["evidence"],
    mark: Partial<OfflineRollCallEvent>,
  ) {
    const copy = crewSnapshot();
    const manifest = copy.manifests.find((item) => item.checkpoint === "after_dive_1");
    const diver = manifest?.divers[0];
    if (!manifest || !diver) throw new Error("missing fixture diver");
    diver.rollCallContext = {
      meetingDay: 0,
      observedEvidenceIds: [],
      conflict: false,
      orderingUnknown: false,
      unknownMeetingDay: false,
      evidence: saved,
    };
    const event: OfflineRollCallEvent = {
      clientEventId: "tap",
      snapshotId: copy.snapshotId,
      snapshotSavedAt: copy.savedAt,
      tripId: manifest.trip.id,
      bookingId: diver.bookingId,
      checkpoint: "after_dive_1",
      status: "not_boarded",
      occurredAt: copy.savedAt,
      note: null,
      meetingDay: 0,
      syncStatus: "pending",
      ...mark,
    };
    return offlineCausalContext(copy, [event], { bookingId: diver.bookingId }, "after_dive_1");
  }

  it("keeps a refused alarm beside the sighting it had seen, as a disagreement", () => {
    const seen = [evidence("server:a", "boarded")];
    const mark = { observedEvidenceIds: ["server:a"] };
    expect(afterDive(seen, mark)).toMatchObject({
      conflict: false,
      observedEvidenceIds: ["client:tap"],
    });
    expect(afterDive(seen, { ...mark, syncStatus: "rejected" })).toMatchObject({
      conflict: true,
      observedEvidenceIds: ["client:tap", "server:a"],
    });
  });

  it("says a day is unknown when any one standing mark names none", () => {
    const undated = [evidence("server:undated", "not_boarded", -1)];
    const context = afterDive(undated, { status: "boarded" });
    expect(context.observedEvidenceIds).toEqual(["client:tap", "server:undated"]);
    expect(context.unknownMeetingDay).toBe(true);
    expect(afterDive([], {}).unknownMeetingDay).toBe(false);
  });

  it("lets a mark replace the one it saw, whatever another day's list holds", () => {
    const saved = [evidence("server:later", "boarded", 1), evidence("server:a", "boarded")];
    const context = afterDive(saved, { observedEvidenceIds: ["server:a"] });
    expect(context.observedEvidenceIds).toEqual(["client:tap"]);
  });
});
