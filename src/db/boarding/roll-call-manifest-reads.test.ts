import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { rollCallEventsBothSubjects, tripScheduleDays } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip, insertTripAssignment } from "@/test/rows";
import { manifestRollCallReads } from "./roll-call-manifest-reads";

const ctx = fileScopedShopContext();
const FIRST = {
  startsAt: new Date("2026-08-01T13:00:00Z"),
  endsAt: new Date("2026-08-01T17:00:00Z"),
};
const SECOND = {
  startsAt: new Date("2026-08-15T13:00:00Z"),
  endsAt: new Date("2026-08-15T17:00:00Z"),
};
const ON_THE_FIRST = "2026-08-01T15:30:00Z";
const ON_THE_SECOND = "2026-08-15T13:30:00Z";

afterEach(() => vi.unstubAllEnvs());

async function departure(days: (typeof FIRST)[]) {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id, {
    startsAt: FIRST.startsAt,
    endsAt: days.at(-1)?.endsAt ?? FIRST.endsAt,
  });
  await db
    .insert(tripScheduleDays)
    .values(days.map((day, index) => ({ tripId: trip.id, dayNumber: index + 1, ...day })));
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  await insertTripAssignment(db, {
    shopId: shop.id,
    tripId: trip.id,
    personId: staff.person.id,
  });
  const diver = await insertPerson(db, shop.id);
  const seat = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });
  const mark = async (
    subject: { bookingId: string } | { subjectKind: "crew"; crewPersonId: string },
    status: "boarded" | "not_boarded" | "cleared",
    meetingDay: number | null,
  ) => {
    const [row] = await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: trip.id,
      ...subject,
      recordedByPersonId: staff.person.id,
      status,
      checkpoint: "after_dive_1",
      meetingDay: meetingDay ?? 0,
      occurredAt: new Date("2026-08-01T15:00:00Z"),
    });
    if (!row) throw new Error("mark not written");
    if (meetingDay === null)
      await db
        .update(rollCallEventsBothSubjects)
        .set({ meetingDay: null })
        .where(eq(rollCallEventsBothSubjects.id, row.id));
  };
  const read = (now: string) => {
    vi.stubEnv("DIVEDAY_CLOCK", now);
    return manifestRollCallReads(db, shop.id, trip.id);
  };
  return {
    diver: { bookingId: seat.id },
    crew: { subjectKind: "crew" as const, crewPersonId: staff.person.id },
    diverKey: `seat:${seat.id}/after_dive_1`,
    crewKey: `after_dive_1\u0000${staff.person.id}`,
    mark,
    read,
  };
}

it("keeps a first-day mark on the first day of a two-day course", async () => {
  const { diver, crew, diverKey, crewKey, mark, read } = await departure([FIRST, SECOND]);
  await mark(diver, "boarded", 0);
  await mark(crew, "boarded", 0);

  const that = await read(ON_THE_FIRST);
  expect(that.causal.meetingDay).toBe(0);
  expect(that.causal.contexts.get(diverKey)).toMatchObject({
    unknownMeetingDay: false,
    evidence: [{ status: "boarded", meetingDay: 0 }],
  });
  expect(that.crewRollCalls.get(crewKey)).toMatchObject({ state: "boarded" });
  expect(that.crewRollCalls.get(crewKey)).not.toHaveProperty("fromEarlierDay");

  const later = await read(ON_THE_SECOND);
  expect(later.causal.meetingDay).toBe(1);
  expect(later.causal.contexts.has(diverKey)).toBe(false);
  expect(later.crewRollCalls.has(crewKey)).toBe(false);
});

it("carries a diver and a crew member not back aboard into the second day, from their own day", async () => {
  const { diver, crew, diverKey, crewKey, mark, read } = await departure([FIRST, SECOND]);
  await mark(diver, "not_boarded", 0);
  await mark(crew, "not_boarded", 0);
  const later = await read(ON_THE_SECOND);
  expect(later.causal.contexts.get(diverKey)).toMatchObject({
    unknownMeetingDay: false,
    evidence: [{ status: "not_boarded", meetingDay: 0 }],
  });
  expect(later.crewRollCalls.get(crewKey)).toMatchObject({
    state: "not_boarded",
    fromEarlierDay: true,
  });
});

it("reads a mark that names no day as day one of a one-day trip", async () => {
  const { diver, crew, diverKey, crewKey, mark, read } = await departure([FIRST]);
  await mark(diver, "boarded", null);
  await mark(crew, "boarded", null);
  const { causal, crewRollCalls } = await read(ON_THE_FIRST);
  expect(causal.contexts.get(diverKey)).toMatchObject({
    unknownMeetingDay: false,
    evidence: [{ status: "boarded", meetingDay: 0 }],
  });
  expect(crewRollCalls.get(crewKey)).toMatchObject({ state: "boarded" });
  expect(crewRollCalls.get(crewKey)).not.toHaveProperty("fromEarlierDay");
});

it("carries a missing mark that names no day on a course, as one whose day is not known", async () => {
  const { diver, crew, diverKey, crewKey, mark, read } = await departure([FIRST, SECOND]);
  await mark(diver, "not_boarded", null);
  await mark(crew, "not_boarded", null);
  const { causal, crewRollCalls } = await read(ON_THE_FIRST);
  expect(causal.contexts.get(diverKey)).toMatchObject({
    unknownMeetingDay: true,
    evidence: [{ status: "not_boarded", meetingDay: -1 }],
  });
  expect(crewRollCalls.get(crewKey)).toMatchObject({ state: "not_boarded", fromEarlierDay: true });
});

it("shows a taken-back mark from a day nobody knows, but not one from a known earlier day", async () => {
  const unknown = await departure([FIRST, SECOND]);
  await unknown.mark(unknown.diver, "cleared", null);
  await unknown.mark(unknown.crew, "boarded", null);
  const { causal } = await unknown.read(ON_THE_FIRST);
  expect([...causal.contexts.keys()]).toEqual([unknown.diverKey]);

  const known = await departure([FIRST, SECOND]);
  await known.mark(known.diver, "cleared", 0);
  expect((await known.read(ON_THE_SECOND)).causal.contexts.size).toBe(0);
});

it("keeps a first-day mark apart from one that names no day", async () => {
  const { diver, diverKey, mark, read } = await departure([FIRST, SECOND]);
  await mark(diver, "boarded", 0);
  await mark(diver, "boarded", null);
  const { causal } = await read(ON_THE_FIRST);
  expect(causal.contexts.get(diverKey)).toMatchObject({ unknownMeetingDay: false });
});
