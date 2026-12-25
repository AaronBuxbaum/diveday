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
