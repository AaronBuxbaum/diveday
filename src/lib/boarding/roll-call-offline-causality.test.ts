import { describe, expect, it } from "vitest";
import { crewSnapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import type { OfflineRollCallEvent } from "./offline-manifests";
import type { RollCallCausalContext } from "./roll-call-causality";
import { causalOfflineResult, offlineCausalContext } from "./roll-call-offline-causality";

type Checkpoint = OfflineRollCallEvent["checkpoint"];
type Statement = RollCallCausalContext["evidence"][number];

const SUBJECT = { bookingId: "ready" };

/** A copy opened on `day` of a trip, one-day unless told how many later days it has. */
function copyOn(day: number, laterDays = 0) {
  const copy = crewSnapshot();
  copy.selectedRollCallMeetingDay = day;
  if (laterDays > 0)
    copy.rollCallDayBoundaries = Array.from({ length: laterDays }, () => copy.savedAt);
  const saves = (checkpoint: Checkpoint, evidence: Statement[]) => {
    const row = copy.manifests
      .find((manifest) => manifest.checkpoint === checkpoint)
      ?.divers.find((diver) => diver.bookingId === SUBJECT.bookingId);
    if (!row) throw new Error("fixture diver missing");
    row.rollCallContext = {
      meetingDay: day,
      observedEvidenceIds: evidence.map((item) => item.id),
      conflict: false,
      orderingUnknown: false,
      unknownMeetingDay: false,
      evidence,
    };
  };
  const tap = (over: Partial<OfflineRollCallEvent>): OfflineRollCallEvent => ({
    ...SUBJECT,
    clientEventId: crypto.randomUUID(),
    tripId: "trip-1",
    snapshotId: copy.snapshotId,
    snapshotSavedAt: copy.savedAt,
    checkpoint: "departure",
    status: "boarded",
    meetingDay: day,
    observedEvidenceIds: [],
    occurredAt: copy.savedAt,
    syncStatus: "pending",
    ...over,
  });
  const context = (checkpoint: Checkpoint, events: OfflineRollCallEvent[] = []) =>
    offlineCausalContext(copy, events, SUBJECT, checkpoint);
  const result = (checkpoint: Checkpoint, events: OfflineRollCallEvent[] = []) =>
    causalOfflineResult(copy, events, SUBJECT, checkpoint);
  return { saves, tap, context, result };
}

const statement = (
  id: string,
  status: Statement["status"],
  meetingDay: number,
  over: Partial<Statement> = {},
): Statement => ({
  id: `server:${id}`,
  status,
  meetingDay,
  recordedByName: "Dana Divemaster",
  occurredAt: "2026-07-20T12:30:00.000Z",
  note: null,
  observedEvidenceIds: [],
  ...over,
});
const ids = (context: RollCallCausalContext) => context.evidence.map((item) => item.id);

describe("which day a queued tap belongs to", () => {
  it("is the only day of a one-day trip when it names none", () => {
    const { tap, context } = copyOn(0);
    expect(context("departure", [tap({ meetingDay: undefined })])).toMatchObject({
      unknownMeetingDay: false,
      evidence: [{ status: "boarded", meetingDay: 0 }],
    });
  });

  it("is unknown on a longer trip when it names none, and never counts anyone aboard", () => {
    const { tap, context, result } = copyOn(0, 1);
    const unnamed = tap({ meetingDay: undefined });
    expect(context("departure", [unnamed]).evidence).toEqual([]);
    expect(result("departure", [unnamed])).toBeUndefined();
    const missing = tap({
      meetingDay: undefined,
      checkpoint: "after_dive_1",
      status: "not_boarded",
    });
    expect(context("after_dive_1", [missing])).toMatchObject({
      unknownMeetingDay: true,
      evidence: [{ status: "not_boarded", meetingDay: -1 }],
    });
  });

  it("is the first day of a longer trip when it says so", () => {
    const { tap, context } = copyOn(0, 1);
    expect(context("departure", [tap({ meetingDay: 0 })])).toMatchObject({
      unknownMeetingDay: false,
      evidence: [{ meetingDay: 0 }],
    });
  });
});

describe("which statements a day's count reads", () => {
  it("leaves out an earlier day's undo and an earlier day's boarding", () => {
    const { saves, context } = copyOn(1, 1);
    saves("after_dive_1", [
      statement("undone", "cleared", 0),
      statement("aboard", "boarded", 0),
      statement("today", "boarded", 1),
    ]);
    expect(ids(context("after_dive_1"))).toEqual(["server:today"]);
  });

  it("keeps an undo of no known day in view, and a boarding of no known day out", () => {
    const { saves, context } = copyOn(1, 1);
    saves("departure", [statement("undo", "cleared", -1), statement("aboard", "boarded", -1)]);
    expect(context("departure")).toMatchObject({
      unknownMeetingDay: true,
      evidence: [{ id: "server:undo" }],
    });
    expect(ids(context("departure"))).toEqual(["server:undo"]);
  });

  it("carries a diver missing after a dive to later days, never back to earlier ones", () => {
    const evidence = [statement("missing", "not_boarded", 1)];
    const later = copyOn(2, 2);
    later.saves("after_dive_1", evidence);
    expect(ids(later.context("after_dive_1"))).toEqual(["server:missing"]);
    const earlier = copyOn(0, 2);
    earlier.saves("after_dive_1", evidence);
    expect(ids(earlier.context("after_dive_1"))).toEqual([]);
  });

  it.each([0, -1])(
    "does not carry a diver left ashore at the dock on day %s to the next",
    (day) => {
      const { saves, context } = copyOn(1, 1);
      saves("departure", [statement("ashore", "not_boarded", day)]);
      expect(ids(context("departure"))).toEqual([]);
    },
  );

  it("does not let a return settle a missing diver while another day's word is unknown", () => {
    const missing = statement("missing", "not_boarded", 0);
    const settled = copyOn(1, 1);
    settled.saves("after_dive_1", [missing]);
    settled.saves("departure", [statement("back", "boarded", 1)]);
    expect(ids(settled.context("after_dive_1"))).toEqual([]);
    const unsure = copyOn(1, 1);
    unsure.saves("after_dive_1", [missing]);
    unsure.saves("departure", [
      statement("back", "boarded", 1),
      statement("whenever", "boarded", -1),
    ]);
    expect(ids(unsure.context("after_dive_1"))).toEqual(["server:missing"]);
  });
});

describe("what a count shows for one diver", () => {
  it("is nothing before anybody spoke, and nothing once the word was taken back", () => {
    const { tap, result } = copyOn(0);
    expect(result("departure")).toBeUndefined();
    expect(result("after_dive_1")).toBeUndefined();
    const aboard = tap({});
    expect(result("departure", [aboard])).toMatchObject({
      state: "boarded",
      pending: true,
      implied: false,
      local: true,
      clientEventId: aboard.clientEventId,
    });
    const undo = tap({
      status: "cleared",
      observedEvidenceIds: [`client:${aboard.clientEventId}`],
      retractsClientEventId: aboard.clientEventId,
    });
    expect(result("departure", [aboard, undo])).toBeUndefined();
  });

  it("can still be undone here unless this tablet's undo of that same mark was refused", () => {
    const { tap, result } = copyOn(0);
    const alarm = tap({ checkpoint: "after_dive_1", status: "not_boarded" });
    const refusedUndo = (retractsClientEventId: string) =>
      tap({
        checkpoint: "after_dive_1",
        status: "cleared",
        syncStatus: "rejected",
        retractsClientEventId,
      });
    const clientEventId = alarm.clientEventId;
    expect(result("after_dive_1", [alarm, refusedUndo("another-mark")])).toMatchObject({
      local: true,
      clientEventId,
    });
    expect(result("after_dive_1", [alarm, refusedUndo(clientEventId)])).toMatchObject({
      state: "not_boarded",
      local: false,
      clientEventId: undefined,
    });
  });

  it("is ashore after a dive too when the diver never left the dock", () => {
    const { tap, result } = copyOn(0);
    const ashore = tap({ status: "not_boarded" });
    expect(result("after_dive_1", [ashore])).toMatchObject({ state: "not_boarded", implied: true });
    expect(result("after_dive_1", [tap({})])).toBeUndefined();
  });

  it.each([
    ["departure", "boarded"],
    ["after_dive_1", "not_boarded"],
  ] as const)("reads two opposing words at %s as %s, and says they conflict", (at, state) => {
    const { saves, result } = copyOn(0);
    const words = [statement("a", "boarded", 0), statement("b", "not_boarded", 0)];
    for (const evidence of [words, [...words].reverse()]) {
      saves(at, evidence);
      expect(result(at)).toMatchObject({ state, evidenceConflict: true, local: false });
    }
  });
});
