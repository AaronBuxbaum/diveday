import { expect, it } from "vitest";
import { identifySavedRollCall } from "@/test/identified-offline-roll-call";
import { crewSnapshot, snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import {
  latestOfflineCrewRollCall,
  latestOfflineRollCall,
} from "./offline-manifest-latest-records";
import type { OfflineRollCallEvent } from "./offline-manifests";

type Role = "diver" | "crew";
function scenario(
  role: Role,
  missingDay = 0,
  missingCheckpoint: "after_dive_1" | "after_dive_2" = "after_dive_1",
) {
  const copy = role === "crew" ? crewSnapshot() : snapshot();
  copy.rollCallDayBoundaries = ["2026-07-21T00:00Z", "2026-07-22T00:00Z"];
  copy.selectedRollCallMeetingDay = 1;
  const subject = role === "crew" ? { crewPersonId: "crew-dana" } : { bookingId: "ready" };
  const rowAt = (checkpoint: "departure" | "after_dive_1" | "after_dive_2") => {
    const manifest = copy.manifests.find((item) => item.checkpoint === checkpoint);
    const row =
      role === "crew"
        ? manifest?.crew.find((item) => item.id === "crew-dana")
        : manifest?.divers.find((item) => item.bookingId === "ready");
    if (!row) throw new Error("fixture subject missing");
    return row;
  };
  const saved = (
    checkpoint: "departure" | "after_dive_1" | "after_dive_2",
    state: "boarded" | "not_boarded",
    day: number,
    identified = true,
  ) => {
    const row = rowAt(checkpoint);
    row.rollCall = { state, occurredAt: copy.savedAt, recordedByName: "Crew" };
    if (identified) {
      identifySavedRollCall(copy, subject, checkpoint, day);
      if (row.rollCallContext) row.rollCallContext.unknownMeetingDay = day < 0;
    }
    return row;
  };
  saved(missingCheckpoint, "not_boarded", missingDay);
  const tap = (
    checkpoint: OfflineRollCallEvent["checkpoint"],
    status: OfflineRollCallEvent["status"],
    day: number,
  ): OfflineRollCallEvent => ({
    ...subject,
    clientEventId: crypto.randomUUID(),
    tripId: "trip-1",
    snapshotId: copy.snapshotId,
    snapshotSavedAt: copy.savedAt,
    checkpoint,
    status,
    meetingDay: day,
    observedEvidenceIds: [],
    occurredAt: "1990-01-01T00:00Z",
    syncStatus: "pending",
  });
  const read = (events: OfflineRollCallEvent[] = []) =>
    role === "crew"
      ? latestOfflineCrewRollCall(copy, events, "crew-dana", missingCheckpoint)
      : latestOfflineRollCall(copy, events, "ready", missingCheckpoint);
  return { copy, rowAt, saved, tap, read };
}

for (const role of ["diver", "crew"] as const) {
  it(`settles known carried ${role} missing with a known intervening-day dock return independently of clocks`, () => {
    const { copy, tap, read } = scenario(role);
    copy.selectedRollCallMeetingDay = 2;
    expect(read([tap("departure", "boarded", 1)])).toBeUndefined();
  });

  it(`settles carried ${role} missing with a return the copy was saved with`, () => {
    const { copy, saved, read } = scenario(role);
    copy.selectedRollCallMeetingDay = 2;
    expect(read()).toMatchObject({ state: "not_boarded" });
    saved("departure", "boarded", 1);
    expect(read()).toBeUndefined();
  });

  it(`settles carried ${role} missing with a return after a dive the copy does not list`, () => {
    const { copy, tap, read } = scenario(role);
    const [first, ...rest] = copy.manifests.filter((item) => item.checkpoint !== "after_dive_2");
    if (!first) throw new Error("fixture checkpoints missing");
    copy.manifests = [first, ...rest];
    expect(read([tap("after_dive_2", "boarded", 0)])).toBeUndefined();
  });

  it(`does not settle ${role} missing when one of two returns has no known source`, () => {
    const { saved, read } = scenario(role);
    const row = saved("after_dive_2", "boarded", 0);
    const context = row.rollCallContext;
    const [known] = context?.evidence ?? [];
    if (!context || !known) throw new Error("fixture context missing");
    expect(read()).toBeUndefined();
    context.evidence.push({ ...known, id: "imported" });
    expect(read()).toMatchObject({ state: "not_boarded" });
  });

  it(`keeps today's own ${role} missing when an earlier day's is settled`, () => {
    const { copy, tap, read } = scenario(role);
    copy.selectedRollCallMeetingDay = 2;
    const today = tap("after_dive_1", "not_boarded", 2);
    const result = read([tap("departure", "boarded", 1), today]);
    expect(result?.state).toBe("not_boarded");
    expect(result?.causalContext?.evidence.map((item) => item.id)).toEqual([
      `client:${today.clientEventId}`,
    ]);
  });

  it(`does not use conflicting later-dive ${role} positive evidence as a return`, () => {
    const { saved, tap, read } = scenario(role);
    saved("after_dive_2", "boarded", 0);
    expect(read([tap("after_dive_2", "not_boarded", 0)])).toMatchObject({ state: "not_boarded" });
  });

  it(`does not use a withdrawn later-dive ${role} positive statement as a return`, () => {
    const { saved, tap, read } = scenario(role);
    saved("after_dive_2", "boarded", 0);
    expect(read([tap("after_dive_2", "cleared", 0)])).toMatchObject({ state: "not_boarded" });
  });

  it(`keeps unknown-day ${role} missing despite a qualified known return`, () => {
    const { tap, read } = scenario(role, -1);
    expect(read([tap("departure", "boarded", 1)])).toMatchObject({ state: "not_boarded" });
  });

  it(`does not let an unidentified legacy ${role} positive settle known missing`, () => {
    const { saved, read } = scenario(role);
    saved("after_dive_2", "boarded", 0, false);
    expect(read()).toMatchObject({ state: "not_boarded" });
  });

  it(`does not settle ${role} missing with an identified positive of no known day`, () => {
    const { saved, read } = scenario(role);
    const row = saved("after_dive_2", "boarded", 0);
    if (!row.rollCallContext) throw new Error("fixture context missing");
    row.rollCallContext.evidence[0].meetingDay = -1;
    expect(read()).toMatchObject({ state: "not_boarded" });
  });

  it(`does not settle conflicted earlier ${role} missing with another checkpoint's return`, () => {
    const { saved, tap, read } = scenario(role);
    saved("after_dive_2", "boarded", 0);
    expect(read([tap("after_dive_1", "boarded", 0)])).toMatchObject({ state: "not_boarded" });
  });

  it(`does not settle ${role} missing after dive two with a later day's earlier dive`, () => {
    const { tap, read } = scenario(role, 0, "after_dive_2");
    expect(read([tap("after_dive_1", "boarded", 1)])).toMatchObject({ state: "not_boarded" });
  });

  it(`does not use a ${role} return from a meeting day beyond the explicit selection`, () => {
    const { tap, read } = scenario(role);
    expect(read([tap("departure", "boarded", 2)])).toMatchObject({ state: "not_boarded" });
  });
}
