import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rollCallEventsBothSubjects, tripScheduleDays } from "@/db/schema";
import { type SeedRollCallEvidenceInput, seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { canonicalRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { DAY_MS, HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { countingShopContext } from "@/test/query-count";
import { insertBooking, insertPerson, insertStaff, insertTrip } from "@/test/rows";
import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { getTripManifest } from "./manifests";
import {
  causalRetractionTarget,
  effectiveCausalRowsForDb,
  manifestRollCallReads,
} from "./roll-call-causal-store";

/** The second day of a two-day trip, with one diver and one crew member to mark after dive one. */
async function secondDay(role: "diver" | "crew") {
  const { db, shop, reef, booking, staff } = await manifestContext();
  const crew = (await getTripManifest(db, shop.id, reef.id, "departure"))?.crew[0];
  if (!crew) throw new Error("fixture missing crew");
  await db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, reef.id));
  await db.insert(tripScheduleDays).values(
    [-1, 0].map((day) => ({
      tripId: reef.id,
      dayNumber: day + 2,
      startsAt: new Date(nowMs() + day * DAY_MS - HOUR_MS),
      endsAt: new Date(nowMs() + day * DAY_MS + HOUR_MS),
    })),
  );
  const checkpoint = "after_dive_1" as const;
  const scope = { shopId: shop.id, tripId: reef.id };
  const subject =
    role === "diver"
      ? { ...scope, checkpoint, bookingId: booking.booking.id }
      : { ...scope, checkpoint, personId: crew.id };
  const mark = async (fields: Partial<SeedRollCallEvidenceInput>) => {
    const [event] = await seedRollCallEvidence(db, {
      ...scope,
      checkpoint,
      ...(role === "diver"
        ? { bookingId: booking.booking.id }
        : { subjectKind: "crew", crewPersonId: crew.id }),
      recordedByPersonId: staff.id,
      status: "boarded",
      occurredAt: nowDate(),
      ...fields,
    });
    if (!event) throw new Error("the mark was not written");
    return event;
  };
  const reads = () => manifestRollCallReads(db, shop.id, reef.id);
  const contextKey = `${role === "diver" ? `seat:${booking.booking.id}` : `crew:${crew.id}`}/${checkpoint}`;
  return { db, subject, crewId: crew.id, recorder: staff.fullName, mark, reads, contextKey };
}

describe.each(["diver", "crew"] as const)("a %s's evidence across meeting days", (role) => {
  it("leaves an earlier day with nothing to say once a later statement answered it", async () => {
    const { db, mark } = await secondDay(role);
    const missing = await mark({ status: "not_boarded", meetingDay: 0 });
    const back = await mark({
      meetingDay: 1,
      observedEvidenceIds: [canonicalRollCallEvidenceId(missing)],
    });
    const rows = await effectiveCausalRowsForDb(db, [
      { event: missing, day: 0 },
      { event: back, day: 1 },
    ]);
    expect(rows.map(({ event }) => [event.status, event.causalFrontier])).toEqual([
      ["cleared", []],
      ["boarded", [canonicalRollCallEvidenceId(back)]],
    ]);
  });

  it("carries the statement it rests on, and passes over one that never arrived", async () => {
    const { mark, reads, contextKey } = await secondDay(role);
    const missing = await mark({ status: "not_boarded", meetingDay: 1 });
    const neverSent = `client:${crypto.randomUUID()}`;
    const back = await mark({
      meetingDay: 1,
      observedEvidenceIds: [neverSent, canonicalRollCallEvidenceId(missing)],
    });
    const context = (await reads()).causal.contexts.get(contextKey);
    expect(context).toMatchObject({
      meetingDay: 1,
      observedEvidenceIds: [canonicalRollCallEvidenceId(back)],
      conflict: false,
      orderingUnknown: false,
      unknownMeetingDay: false,
    });
    expect(context?.evidence.map((item) => item.id)).toEqual([canonicalRollCallEvidenceId(back)]);
    expect(context?.ancestry?.map((node) => node.id)).toEqual(
      [back, missing].map(canonicalRollCallEvidenceId),
    );
  });

  it("shows an earlier day's missing beside today's own word, and says a day is unknown", async () => {
    const { mark, reads, contextKey } = await secondDay(role);
    const undone = await mark({ status: "not_boarded", meetingDay: -1 });
    const undo = await mark({
      status: "cleared",
      meetingDay: -1,
      observedEvidenceIds: [],
      retractsEventId: undone.id,
    });
    const today = await mark({ meetingDay: 1, observedEvidenceIds: [] });
    const context = (await reads()).causal.contexts.get(contextKey);
    expect(new Set(context?.observedEvidenceIds)).toEqual(
      new Set([undo, today].map(canonicalRollCallEvidenceId)),
    );
    expect(context?.unknownMeetingDay).toBe(true);
    expect(context?.conflict).toBe(false);
    const shown = context?.evidence.find((item) => item.eventId === undo.id);
    expect(shown).toMatchObject({
      status: "cleared",
      meetingDay: -1,
      retracts: canonicalRollCallEvidenceId(undone),
    });
    expect(context?.ancestry?.map((node) => node.id)).toContain(
      canonicalRollCallEvidenceId(undone),
    );
  });

  it("calls two unseen answers a conflict only while they disagree", async () => {
    const { mark, reads, contextKey } = await secondDay(role);
    const conflict = async () => (await reads()).causal.contexts.get(contextKey)?.conflict;
    await mark({ meetingDay: 1, observedEvidenceIds: [] });
    await mark({ meetingDay: 1, observedEvidenceIds: [] });
    expect(await conflict()).toBe(false);
    await mark({ status: "not_boarded", meetingDay: 1, observedEvidenceIds: [] });
    expect(await conflict()).toBe(true);
  });

  it("stops calling the day unknown once today's word answered that mark", async () => {
    const { mark, reads, contextKey } = await secondDay(role);
    const missing = await mark({ status: "not_boarded", meetingDay: -1 });
    await mark({ meetingDay: 1, observedEvidenceIds: [canonicalRollCallEvidenceId(missing)] });
    const context = (await reads()).causal.contexts.get(contextKey);
    expect(context).toMatchObject({ unknownMeetingDay: false, conflict: false });
  });

  it("undoes only the standing statement it names", async () => {
    const { db, subject, mark } = await secondDay(role);
    const target = await mark({ meetingDay: 1, clientEventId: crypto.randomUUID() });
    const undo = (input: Partial<Parameters<typeof causalRetractionTarget>[2]>) =>
      causalRetractionTarget(db, subject, { meetingDay: 1, ...input });

    expect(await undo({ retractsEventId: target.id.toUpperCase() })).toBe(target.id);
    expect(await undo({ retractsClientEventId: target.clientEventId ?? "" })).toBe(target.id);
    expect(await undo({ retractsEventId: crypto.randomUUID() })).toBeUndefined();
    expect(
      await undo({ retractsEventId: target.id, observedEvidenceIds: [`server:${target.id}`] }),
    ).toBeUndefined();

    await mark({
      status: "cleared",
      meetingDay: 1,
      observedEvidenceIds: [canonicalRollCallEvidenceId(target)],
      retractsEventId: target.id,
    });
    expect(await undo({ retractsEventId: target.id })).toBeUndefined();
  });
});

it("says a crew member's earlier-day missing came over, and today's own mark did not", async () => {
  const { crewId, recorder, mark, reads } = await secondDay("crew");
  const key = `after_dive_1\u0000${crewId}`;
  const missing = await mark({ status: "not_boarded", meetingDay: 0 });
  expect((await reads()).crewRollCalls.get(key)).toEqual({
    state: "not_boarded",
    occurredAt: missing.occurredAt,
    recordedByName: recorder,
    note: null,
    eventId: missing.id,
    fromEarlierDay: true,
  });
  const today = await mark({ meetingDay: 1, observedEvidenceIds: [`server:${missing.id}`] });
  const now = (await reads()).crewRollCalls.get(key);
  expect(now).toMatchObject({ state: "boarded", eventId: today.id });
  expect(now).not.toHaveProperty("fromEarlierDay");
});

it("reads a stored mark that names no meeting day as the only day of a one-day trip", async () => {
  const { db, shop, reef, booking, staff } = await manifestContext();
  const [event] = await seedRollCallEvidence(db, {
    shopId: shop.id,
    tripId: reef.id,
    bookingId: booking.booking.id,
    recordedByPersonId: staff.id,
    status: "boarded",
    occurredAt: nowDate(),
  });
  if (!event) throw new Error("the mark was not written");
  await db
    .update(rollCallEventsBothSubjects)
    .set({ meetingDay: null })
    .where(eq(rollCallEventsBothSubjects.id, event.id));
  const { causal } = await manifestRollCallReads(db, shop.id, reef.id);
  expect(causal.contexts.get(`seat:${booking.booking.id}/departure`)).toMatchObject({
    meetingDay: 0,
    unknownMeetingDay: false,
    evidence: [{ eventId: event.id, meetingDay: 0 }],
  });
});

it("looks up only the half of the boat the offline marks are about", async () => {
  const { db, uncounted, shop, statements, reset } = await countingShopContext();
  const trip = await insertTrip(uncounted, shop.id);
  const diver = await insertPerson(uncounted, shop.id);
  const mate = await insertStaff(uncounted, shop.id, ["captain"]);
  const seat = { shopId: shop.id, tripId: trip.id };
  const booked = await insertBooking(uncounted, { ...seat, personId: diver.id });
  const said = {
    ...seat,
    recordedByPersonId: mate.id,
    occurredAt: nowDate(),
    source: "offline" as const,
  };
  const [aboard, crewAboard] = await seedRollCallEvidence(uncounted, [
    { ...said, status: "boarded", bookingId: booked.id },
    { ...said, status: "boarded", subjectKind: "crew", crewPersonId: mate.id },
  ]);
  if (!aboard || !crewAboard) throw new Error("the marks were not written");
  const asked = async (event: typeof aboard) => {
    reset();
    await effectiveCausalRowsForDb(db, [{ event, day: 0 }]);
    return ["bookings", "trip_assignments"].filter((table) =>
      statements.some((sent) => sent.includes(`from "${table}"`)),
    );
  };
  expect(await asked(aboard)).toEqual(["bookings"]);
  expect(await asked(crewAboard)).toEqual(["trip_assignments"]);
});
