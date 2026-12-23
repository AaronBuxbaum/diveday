import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { diveDaysBefore, diveDaysBeforeEach } from "@/db/after-the-dive/executed-dives";
import { listGearAssignmentsOnTrips, listTripGearAssignments } from "@/db/gear/gear-availability";
import { listTripPrepDivers, listTripPrepDiversByTrip } from "@/db/gear/rental-fit";
import { readReminderFlySafeHours } from "@/db/safety/fly-safe-plan";
import { bookings, executedDives, shops, tripsWithDeleted } from "@/db/schema";
import {
  markableTrainingDives,
  markableTrainingDivesFor,
  trainingDiveReachesOn,
  trainingDiveReachOn,
} from "@/db/training/training-mark-resolve";
import { listTripDives, listTripDivesFor } from "@/db/trips/trips";
import { findSimilarDivers, findSimilarDiversFor } from "@/features/people/divers";
import { readCrewReportsOn, readMorningReport } from "@/features/public-site/morning-report";
import {
  courseMaterialsDoneByPerson,
  courseMaterialsDoneBySeat,
} from "@/features/training/course-materials";
import { getTripPrep, listPrepChecklists } from "@/features/trips/trip-prep";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { DAY_MS, HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";

const ctx = fileScopedShopContext();

const NOBODY = "00000000-0000-4000-8000-0000000000ff";

async function seats() {
  const rows = await ctx.db
    .select({
      bookingId: bookings.id,
      personId: bookings.personId,
      participantType: bookings.participantType,
      trip: {
        id: tripsWithDeleted.id,
        startsAt: tripsWithDeleted.startsAt,
        courseId: tripsWithDeleted.courseId,
      },
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(eq(bookings.shopId, ctx.shop.id))
    .orderBy(tripsWithDeleted.startsAt, bookings.id);
  const stride = Math.max(1, Math.floor(rows.length / 60));
  return rows.filter((_, index) => index % stride === 0);
}

const tripIdsOf = (rows: Awaited<ReturnType<typeof seats>>) => [
  ...new Set(rows.map((row) => row.trip.id)),
];

describe("a batched read answers each row as if it were asked alone", () => {
  it("dive days before each departure, and the fly-safe hours", async () => {
    const { db, shop } = ctx;
    const rows = await seats();
    const everyOther = tripIdsOf(rows).filter((_, index) => index % 2 === 0);
    await db
      .update(tripsWithDeleted)
      .set({ plannedDives: 1 })
      .where(inArray(tripsWithDeleted.id, everyOther));
    const [first] = rows;
    if (!first) throw new Error("seeded seats missing");
    const asked = [...rows, { ...first, personId: NOBODY }];
    const flat = asked.map(({ personId, trip }) => ({ personId, startsAt: trip.startsAt }));
    const days = await diveDaysBeforeEach(db, shop.id, flat, shop.timezone);
    const hours = await readReminderFlySafeHours(db, shop, asked);
    for (const [index, seat] of asked.entries()) {
      const { personId, trip } = seat;
      const alone = await diveDaysBefore(db, shop.id, [personId], trip.startsAt, shop.timezone);
      expect(days[index]).toEqual({
        dived: alone.dived.has(personId),
        decompression: alone.decompression.has(personId),
      });
      expect([hours[index]]).toEqual(await readReminderFlySafeHours(db, shop, [seat]));
    }
    expect(new Set(days.map((day) => day.dived))).toEqual(new Set([true, false]));
    expect(days.at(-1)).toEqual({ dived: false, decompression: false });
    expect(new Set(hours)).toEqual(new Set([null, 18, 24]));

    const { shop: other } = await otherShop(db);
    const across = await diveDaysBeforeEach(db, other.id, flat, shop.timezone);
    expect(across.every((day) => !day.dived && !day.decompression)).toBe(true);
    const elsewhere = await readReminderFlySafeHours(db, other, asked);
    expect(elsewhere.every((hour) => hour === null)).toBe(true);
    expect(await diveDaysBeforeEach(db, shop.id, [], shop.timezone)).toEqual([]);
  });

  it("each departure's dives, prep list, held gear and tank count", async () => {
    const { db, shop } = ctx;
    const tripIds = tripIdsOf(await seats()).slice(0, 25);
    const { shop: other, trip: theirs } = await otherShop(db);
    const asked = [...tripIds, theirs.id];
    const dives = await listTripDivesFor(db, shop.id, asked);
    const divers = await listTripPrepDiversByTrip(db, shop.id, asked);
    const gear = await listGearAssignmentsOnTrips(db, shop.id, asked);
    const checklists = await listPrepChecklists(db, shop, asked);
    let held = 0;
    for (const id of tripIds) {
      expect(dives.get(id) ?? []).toEqual(await listTripDives(db, shop.id, id));
      expect(divers.get(id) ?? []).toEqual(await listTripPrepDivers(db, shop.id, id));
      for (const [bookingId, units] of await listTripGearAssignments(db, shop.id, id)) {
        held += units.length;
        expect(gear.get(bookingId)).toEqual(units);
      }
      expect(checklists.get(id) ?? null).toEqual(
        (await getTripPrep(db, shop, id, nowDate()))?.checklist ?? null,
      );
    }
    expect(held).toBeGreaterThan(0);
    expect([...gear.values()].flat()).toHaveLength(held);
    expect(checklists.size).toBeGreaterThan(5);
    for (const answer of [dives, divers, checklists]) expect(answer.has(theirs.id)).toBe(false);
    expect((await listTripDivesFor(db, other.id, tripIds)).size).toBe(0);
    expect((await listTripPrepDiversByTrip(db, other.id, tripIds)).size).toBe(0);
    expect((await listGearAssignmentsOnTrips(db, other.id, tripIds)).size).toBe(0);
    expect((await listPrepChecklists(db, { ...shop, id: other.id }, tripIds)).size).toBe(0);
  });

  it("the training dives each diver could mark on each departure", async () => {
    const { db, shop } = ctx;
    const rows = await seats();
    const students = [
      ...new Set(rows.flatMap((row) => (row.trip.courseId ? [row.personId] : []))),
    ].slice(0, 6);
    const charters = rows.filter((row) => !row.trip.courseId).map((row) => row.trip);
    const asked = [...students, NOBODY].flatMap((personId) =>
      charters.slice(-12).map((departure) => ({ personId, departure })),
    );
    const batched = await markableTrainingDivesFor(db, shop.id, asked);
    const reaches = await trainingDiveReachesOn(db, shop.id, tripIdsOf(rows));
    for (const [index, { personId, departure }] of asked.entries())
      expect(batched[index]).toEqual(await markableTrainingDives(db, shop.id, personId, departure));
    for (const id of tripIdsOf(rows))
      expect(reaches.get(id) ?? null).toBe(await trainingDiveReachOn(db, shop.id, id));
    expect(reaches.size).toBeGreaterThan(0);
    const { shop: other } = await otherShop(db);
    expect((await trainingDiveReachesOn(db, other.id, tripIdsOf(rows))).size).toBe(0);
    expect((await markableTrainingDivesFor(db, other.id, asked)).flat()).toEqual([]);
  });

  it("whether each student finished the materials of the course they are asked about", async () => {
    const { db, shop } = ctx;
    const taught = (await seats()).filter((row) => row.trip.courseId);
    const [ticked] = taught;
    if (!ticked) throw new Error("seeded course seat missing");
    await db
      .update(bookings)
      .set({ courseMaterialsDoneAt: nowDate(), courseMaterialsDoneByPersonId: ticked.personId })
      .where(eq(bookings.id, ticked.bookingId));
    const asked = taught.flatMap(({ personId, trip }) => [
      { personId, courseId: trip.courseId ?? NOBODY, around: trip.startsAt },
      { personId, courseId: NOBODY, around: trip.startsAt },
      {
        personId,
        courseId: trip.courseId ?? NOBODY,
        around: new Date(trip.startsAt.getTime() + 900 * DAY_MS),
      },
    ]);
    const done = await courseMaterialsDoneBySeat(db, shop.id, asked);
    expect(done[0]?.byPersonId).toBe(ticked.personId);
    expect(done.slice(1, 3)).toEqual([null, null]);
    for (const [index, { personId, courseId, around }] of asked.entries()) {
      const input = { shopId: shop.id, courseId, personIds: [personId], around };
      const alone = await courseMaterialsDoneByPerson(db, input);
      expect(done[index]).toEqual(alone.get(personId) ?? null);
    }
    const { shop: other } = await otherShop(db);
    const across = await courseMaterialsDoneBySeat(db, other.id, asked);
    expect(across.every((mark) => mark === null)).toBe(true);
  });

  it("who each name reads like", async () => {
    const { db, shop } = ctx;
    const { shop: other, person } = await otherShop(db);
    const names = ["Marisol Vega", "zzqx", "other diver", " MARISOL VEGA ", ""];
    const batched = await findSimilarDiversFor(db, shop.id, names);
    for (const [index, name] of names.entries())
      expect(batched[index]).toEqual(await findSimilarDivers(db, shop.id, name));
    expect(batched[1]).toEqual([]);
    expect(batched[3]).toEqual(batched[0]);
    expect(batched.flat().map((diver) => diver.id)).not.toContain(person.id);
    const [theirs] = await findSimilarDiversFor(db, other.id, ["other diver"]);
    expect(theirs?.map((diver) => diver.id)).toEqual([person.id]);
  });

  it("one date's crew reports for each shop, on the shop's own calendar", async () => {
    const { db } = ctx;
    const now = nowDate();
    const { shop: other, trip } = await otherShop(db);
    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(now.getTime() - 28 * HOUR_MS),
        endsAt: new Date(now.getTime() - DAY_MS),
      })
      .where(eq(tripsWithDeleted.id, trip.id));
    await db.insert(executedDives).values({
      shopId: other.id,
      tripId: trip.id,
      diveNumber: 1,
      exitedAt: new Date(now.getTime() - 25 * HOUR_MS),
      observedConditions: { visibility: "Theirs", current: "Light" },
    });
    const zones = await db
      .select({ id: shops.id, timezone: shops.timezone })
      .from(shops)
      .orderBy(shops.id);
    let seen = 0;
    for (const daysAgo of [0, 1, 2, 3]) {
      const date = calendarDateInTimezone(new Date(now.getTime() - daysAgo * DAY_MS), "UTC");
      const reports = await readCrewReportsOn(db, zones, { date, now });
      expect([...reports.keys()]).toEqual(zones.map((zone) => zone.id));
      for (const zone of zones) {
        const alone = await readMorningReport(db, {
          shopId: zone.id,
          timeZone: zone.timezone,
          now,
        });
        const day = alone.days.find((entry) => entry.date === date);
        expect(reports.get(zone.id)).toEqual(day?.dives ?? []);
        seen += reports.get(zone.id)?.length ?? 0;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});
