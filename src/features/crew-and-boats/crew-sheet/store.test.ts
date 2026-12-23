// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  bookings,
  cards,
  courses,
  peopleWithRemoved,
  personRoles,
  shops,
  tripAssignments,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema/index";
import { unseededTestDb } from "@/test/db";
import { insertTip } from "@/test/tips";
import { assembleCrewSheet } from "./rules";
import { crewSheetForMonth } from "./store";

/**
 * The crew sheet's reader (N-43).
 *
 * Built on a bare shop rather than the demo seed on purpose: every number here
 * is an exact one, and the seed's 48 departures would turn each assertion into
 * a moving target.
 */

/**
 * **A shop behind UTC**, which is where the month-boundary bug lives.
 * Los Angeles is UTC-7 in July, so a departure at 23:00 on the 31st is
 * 06:00Z on 1 August — inside the shop's July and outside a UTC one.
 */
const ZONE = "America/Los_Angeles";
const JULY = { year: 2026, month: 7 };
const LATER = new Date("2027-06-01T00:00:00Z");

async function bareShop(db: AppDb) {
  const [shop] = await db
    .insert(shops)
    .values({ name: "Bare Reef", slug: `crew-sheet-${randomUUID()}`, timezone: ZONE })
    .returning();
  if (!shop) throw new Error("shop insert failed");
  return shop;
}

async function crewMember(db: AppDb, shopId: string, fullName: string) {
  const [person] = await db.insert(peopleWithRemoved).values({ shopId, fullName }).returning();
  if (!person) throw new Error("person insert failed");
  return person;
}

async function departure(
  db: AppDb,
  shopId: string,
  input: {
    title: string;
    startsAt: string;
    hours: number;
    deletedAt?: Date;
    cancelled?: boolean;
    courseId?: string;
    isRehearsal?: boolean;
  },
) {
  const startsAt = new Date(input.startsAt);
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId,
      title: input.title,
      startsAt,
      endsAt: new Date(startsAt.getTime() + input.hours * 60 * 60 * 1000),
      capacity: 8,
      plannedDives: 2,
      deletedAt: input.deletedAt ?? null,
      courseId: input.courseId ?? null,
      isRehearsal: input.isRehearsal ?? false,
      isPrivate: input.isRehearsal ?? false,
      ...(input.cancelled ? { status: "cancelled" as const, cancelledAt: startsAt } : {}),
    })
    .returning();
  if (!trip) throw new Error("trip insert failed");
  return trip;
}

async function tipOn(
  db: AppDb,
  shopId: string,
  tripId: string,
  amountCents: number,
  status = "paid",
) {
  const person = await crewMember(db, shopId, "Tipping Diver");
  const [booking] = await db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId, tripId, personId: person.id })
    .returning();
  if (!booking) throw new Error("booking insert failed");
  await insertTip(db, {
    shopId,
    bookingId: booking.id,
    status: status as "paid" | "pending" | "expired",
    stripeAccountId: "acct_test",
    stripeSessionId: `cs_${randomUUID()}`,
    currency: "usd",
    amountCents,
  });
}

describe("crewSheetForMonth", () => {
  it("reports each crew member's departures, job, hours and tips for the month", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    const ben = await crewMember(db, shop.id, "Ben Okafor");

    const morning = await departure(db, shop.id, {
      title: "Two-tank reef",
      startsAt: "2026-07-08T15:00:00Z", // 08:00 local
      hours: 4,
    });
    const afternoon = await departure(db, shop.id, {
      title: "Wreck",
      startsAt: "2026-07-09T20:00:00Z", // 13:00 local
      hours: 3,
    });
    await db.insert(tripAssignments).values([
      { shopId: shop.id, tripId: morning.id, personId: ana.id, tripRole: "divemaster" },
      { shopId: shop.id, tripId: morning.id, personId: ben.id, tripRole: "captain" },
      { shopId: shop.id, tripId: afternoon.id, personId: ana.id, tripRole: "instructor" },
    ]);
    await tipOn(db, shop.id, morning.id, 6000);

    const rows = assembleCrewSheet(await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER));
    expect(rows.map((row) => row.personName)).toEqual(["Ana Reyes", "Ben Okafor"]);
    expect(rows[0]).toMatchObject({
      departures: 2,
      minutes: 7 * 60,
      roles: ["instructor", "divemaster"],
      tipsCents: 3000,
    });
    expect(rows[1]).toMatchObject({
      departures: 1,
      minutes: 4 * 60,
      roles: ["captain"],
      tipsCents: 3000,
    });
  });

  /**
   * **The bug this feature is shaped to have.** A month is a wall-clock date
   * range in the shop's own zone, not a UTC instant range. Bracket it in UTC
   * and the 31st's sunset charter falls out of July while the 30th-of-June
   * night dive falls into it — and both sheets still add up, so nobody ever
   * notices which month a departure landed in.
   */
  it("brackets the month in the shop's own zone, not in UTC", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");

    // 23:00 on 31 July in Los Angeles — already 1 August in UTC.
    const lastNight = await departure(db, shop.id, {
      title: "July's last night dive",
      startsAt: "2026-08-01T06:00:00Z",
      hours: 2,
    });
    // 23:00 on 30 June in Los Angeles — already 1 July in UTC.
    const juneNight = await departure(db, shop.id, {
      title: "June's last night dive",
      startsAt: "2026-07-01T06:00:00Z",
      hours: 2,
    });
    // 00:30 on 1 July in Los Angeles, comfortably inside the shop's July.
    const julyFirst = await departure(db, shop.id, {
      title: "July's first boat",
      startsAt: "2026-07-01T07:30:00Z",
      hours: 2,
    });
    await db.insert(tripAssignments).values([
      { shopId: shop.id, tripId: lastNight.id, personId: ana.id, tripRole: "divemaster" },
      { shopId: shop.id, tripId: juneNight.id, personId: ana.id, tripRole: "divemaster" },
      { shopId: shop.id, tripId: julyFirst.id, personId: ana.id, tripRole: "divemaster" },
    ]);
    await tipOn(db, shop.id, lastNight.id, 5000);
    await tipOn(db, shop.id, juneNight.id, 9900);

    const july = await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER);
    expect(july.assignments.map((row) => row.tripId).sort()).toEqual(
      [lastNight.id, julyFirst.id].sort(),
    );
    // June's tip belongs to June's sheet, even though its instant is in July.
    expect(july.tips).toEqual([{ tripId: lastNight.id, amountCents: 5000 }]);

    const june = await crewSheetForMonth(db, shop.id, ZONE, { year: 2026, month: 6 }, LATER);
    expect(june.assignments.map((row) => row.tripId)).toEqual([juneNight.id]);
    expect(june.tips).toEqual([{ tripId: juneNight.id, amountCents: 9900 }]);

    // Nothing is counted twice and nothing falls between the two sheets.
    expect(assembleCrewSheet(july)[0]?.departures).toBe(2);
    expect(assembleCrewSheet(june)[0]?.departures).toBe(1);
  });

  it("rolls a December month into the next year", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    // 23:00 on 31 December in Los Angeles — 1 January in UTC.
    const newYearsEve = await departure(db, shop.id, {
      title: "New Year's Eve night dive",
      startsAt: "2027-01-01T07:00:00Z",
      hours: 2,
    });
    await db
      .insert(tripAssignments)
      .values([
        { shopId: shop.id, tripId: newYearsEve.id, personId: ana.id, tripRole: "divemaster" },
      ]);

    const december = await crewSheetForMonth(db, shop.id, ZONE, { year: 2026, month: 12 }, LATER);
    expect(december.assignments.map((row) => row.tripId)).toEqual([newYearsEve.id]);
    const january = await crewSheetForMonth(db, shop.id, ZONE, { year: 2027, month: 1 }, LATER);
    expect(january.assignments).toEqual([]);
  });

  it("prints no line for a crew member who worked no departures that month", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    await crewMember(db, shop.id, "Off-roster Cleo");
    const trip = await departure(db, shop.id, {
      title: "Two-tank reef",
      startsAt: "2026-07-08T15:00:00Z",
      hours: 4,
    });
    await db
      .insert(tripAssignments)
      .values([{ shopId: shop.id, tripId: trip.id, personId: ana.id }]);

    const rows = assembleCrewSheet(await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER));
    expect(rows.map((row) => row.personName)).toEqual(["Ana Reyes"]);
    // No job was named on the sailing, which the sheet says rather than guessing.
    expect(rows[0]?.roles).toEqual([]);
    expect(rows[0]?.roleUnspecified).toBe(true);
  });

  it("gives a departure that took no tips a zero", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    const trip = await departure(db, shop.id, {
      title: "Two-tank reef",
      startsAt: "2026-07-08T15:00:00Z",
      hours: 4,
    });
    await db
      .insert(tripAssignments)
      .values([{ shopId: shop.id, tripId: trip.id, personId: ana.id }]);

    const input = await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER);
    expect(input.tips).toEqual([]);
    expect(assembleCrewSheet(input)[0]).toMatchObject({ departures: 1, tipsCents: 0 });
  });

  it("counts only money the shop actually has", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    const trip = await departure(db, shop.id, {
      title: "Two-tank reef",
      startsAt: "2026-07-08T15:00:00Z",
      hours: 4,
    });
    await db
      .insert(tripAssignments)
      .values([{ shopId: shop.id, tripId: trip.id, personId: ana.id }]);
    await tipOn(db, shop.id, trip.id, 4000, "paid");
    await tipOn(db, shop.id, trip.id, 9900, "pending");
    await tipOn(db, shop.id, trip.id, 7700, "expired");

    const input = await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER);
    expect(input.tips).toEqual([{ tripId: trip.id, amountCents: 4000 }]);
  });

  it("leaves a canceled or deleted departure off the sheet", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    const blownOut = await departure(db, shop.id, {
      title: "Blown out",
      startsAt: "2026-07-08T15:00:00Z",
      hours: 4,
      cancelled: true,
    });
    const deleted = await departure(db, shop.id, {
      title: "Never happened",
      startsAt: "2026-07-09T15:00:00Z",
      hours: 4,
      deletedAt: new Date("2026-07-01T00:00:00Z"),
    });
    await db.insert(tripAssignments).values([
      { shopId: shop.id, tripId: blownOut.id, personId: ana.id, tripRole: "divemaster" },
      { shopId: shop.id, tripId: deleted.id, personId: ana.id, tripRole: "divemaster" },
    ]);
    await tipOn(db, shop.id, blownOut.id, 5000);

    const input = await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER);
    expect(input.assignments).toEqual([]);
    expect(input.tips).toEqual([]);
  });

  /**
   * A three-day course is three working days, not the seventy-two hours
   * `ends_at - starts_at` would claim — the difference between a plausible
   * sheet and a nonsensical one.
   */
  it("counts a multi-day course as its own scheduled days, not wall-to-wall", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    const course = await departure(db, shop.id, {
      title: "Open Water — three-day course",
      startsAt: "2026-07-10T15:00:00Z",
      hours: 72,
    });
    await db.insert(tripScheduleDays).values([
      {
        tripId: course.id,
        dayNumber: 1,
        startsAt: new Date("2026-07-10T15:00:00Z"),
        endsAt: new Date("2026-07-10T21:00:00Z"),
      },
      {
        tripId: course.id,
        dayNumber: 2,
        startsAt: new Date("2026-07-11T15:00:00Z"),
        endsAt: new Date("2026-07-11T20:00:00Z"),
      },
      {
        tripId: course.id,
        dayNumber: 3,
        startsAt: new Date("2026-07-12T15:00:00Z"),
        endsAt: new Date("2026-07-12T19:00:00Z"),
      },
    ]);
    await db
      .insert(tripAssignments)
      .values([{ shopId: shop.id, tripId: course.id, personId: ana.id, tripRole: "instructor" }]);

    const rows = assembleCrewSheet(await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER));
    expect(rows[0]).toMatchObject({ departures: 1, days: 3, minutes: 15 * 60 });
  });

  it("credits the instructor, not the divemaster, with each student who turned up", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const lead = await crewMember(db, shop.id, "Ana Reyes");
    const helper = await crewMember(db, shop.id, "Ben Okafor");
    const unspecified = await crewMember(db, shop.id, "Cleo Diaz");
    await db.insert(personRoles).values([{ personId: unspecified.id, role: "instructor" }]);
    const [course] = await db
      .insert(courses)
      .values({ shopId: shop.id, title: "Open Water", slug: "open-water" })
      .returning();
    if (!course) throw new Error("course insert failed");
    const session = (day: string) =>
      departure(db, shop.id, {
        title: "Open Water",
        startsAt: `2026-07-${day}T15:00:00Z`,
        hours: 4,
        courseId: course.id,
      });
    const first = await session("08");
    const second = await session("09");
    const charter = await departure(db, shop.id, {
      title: "Two-tank reef",
      startsAt: "2026-07-09T21:00:00Z",
      hours: 3,
    });
    const roster = [first, second, charter].map((trip) => ({ shopId: shop.id, tripId: trip.id }));
    await db
      .insert(tripAssignments)
      .values([
        ...roster.map((row) => ({ ...row, personId: lead.id, tripRole: "instructor" as const })),
        ...roster.map((row) => ({ ...row, personId: helper.id, tripRole: "divemaster" as const })),
        ...roster.map((row) => ({ ...row, personId: unspecified.id })),
      ]);
    const students = await Promise.all(
      ["One", "Two", "Absent", "Cancelled", "Snorkeler", "Charter diver"].map((name) =>
        crewMember(db, shop.id, name),
      ),
    );
    const seat = (
      tripId: string,
      index: number,
      extra: Partial<typeof bookings.$inferInsert> = {},
    ) => ({
      bookedAs: "diver" as const,
      shopId: shop.id,
      tripId,
      personId: students[index]?.id ?? "",
      ...extra,
    });
    await db
      .insert(bookings)
      .values([
        seat(first.id, 0),
        seat(second.id, 0),
        seat(first.id, 1),
        seat(first.id, 2, { status: "no_show" }),
        seat(first.id, 3, { status: "cancelled" }),
        seat(first.id, 4, { bookedAs: "snorkeler", participantType: "snorkeler" }),
        seat(charter.id, 5),
      ]);

    const rows = assembleCrewSheet(await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER));
    expect(rows).toMatchObject([
      { personName: "Ana Reyes", departures: 3, days: 2, studentsTaught: 2 },
      { personName: "Ben Okafor", departures: 3, days: 2, studentsTaught: 0 },
      { personName: "Cleo Diaz", departures: 3, days: 2, studentsTaught: 2 },
    ]);
  });

  it("counts the students each person certified in the month, never a deleted card's", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const other = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    const student = await crewMember(db, shop.id, "Student");
    const retracted = await crewMember(db, shop.id, "Retracted");
    const card = (extra: Partial<typeof cards.$inferInsert>) => ({
      shopId: shop.id,
      personId: student.id,
      issuedByPersonId: ana.id,
      kind: "level" as const,
      agency: "padi" as const,
      level: "open_water" as const,
      status: "verified" as const,
      identifier: randomUUID(),
      issuedByShopAt: new Date("2026-08-01T06:00:00Z"),
      ...extra,
    });
    await db.insert(cards).values([
      card({}),
      card({ level: "advanced_open_water" }),
      card({ level: "rescue", issuedByShopAt: new Date("2026-08-01T07:00:00Z") }),
      card({
        personId: retracted.id,
        deletedAt: new Date("2026-07-20T00:00:00Z"),
        deletionKind: "system",
      }),
    ]);

    const rows = assembleCrewSheet(await crewSheetForMonth(db, shop.id, ZONE, JULY, LATER));
    expect(rows).toMatchObject([{ personName: "Ana Reyes", departures: 0, studentsCertified: 1 }]);
    expect((await crewSheetForMonth(db, other.id, ZONE, JULY, LATER)).certified).toEqual([]);
  });

  it("counts only what has sailed: no booked-out boat, no course day still to come, no practice", async () => {
    const db = await unseededTestDb();
    const shop = await bareShop(db);
    const ana = await crewMember(db, shop.id, "Ana Reyes");
    const course = await departure(db, shop.id, {
      title: "Open Water",
      startsAt: "2026-07-10T15:00:00Z",
      hours: 30,
    });
    await db.insert(tripScheduleDays).values(
      ["10", "11"].map((day, index) => ({
        tripId: course.id,
        dayNumber: index + 1,
        startsAt: new Date(`2026-07-${day}T15:00:00Z`),
        endsAt: new Date(`2026-07-${day}T21:00:00Z`),
      })),
    );
    const nextWeek = await departure(db, shop.id, {
      title: "Next week",
      startsAt: "2026-07-17T15:00:00Z",
      hours: 4,
    });
    const practice = await departure(db, shop.id, {
      title: "Practice",
      startsAt: "2026-07-09T15:00:00Z",
      hours: 4,
      isRehearsal: true,
    });
    await db.insert(tripAssignments).values(
      [course, nextWeek, practice].map((trip) => ({
        shopId: shop.id,
        tripId: trip.id,
        personId: ana.id,
      })),
    );

    const midCourse = new Date("2026-07-10T22:00:00Z");
    const rows = assembleCrewSheet(await crewSheetForMonth(db, shop.id, ZONE, JULY, midCourse));
    expect(rows).toMatchObject([{ departures: 1, days: 1, minutes: 6 * 60 }]);
  });

  it("never reads another shop's crew or tips", async () => {
    const db = await unseededTestDb();
    const mine = await bareShop(db);
    const theirs = await bareShop(db);
    const ana = await crewMember(db, mine.id, "Ana Reyes");
    const rival = await crewMember(db, theirs.id, "Rival Crew");
    const myTrip = await departure(db, mine.id, {
      title: "Mine",
      startsAt: "2026-07-08T15:00:00Z",
      hours: 4,
    });
    const theirTrip = await departure(db, theirs.id, {
      title: "Theirs",
      startsAt: "2026-07-08T15:00:00Z",
      hours: 4,
    });
    await db.insert(tripAssignments).values([
      { shopId: mine.id, tripId: myTrip.id, personId: ana.id },
      { shopId: theirs.id, tripId: theirTrip.id, personId: rival.id },
    ]);
    await tipOn(db, theirs.id, theirTrip.id, 8800);

    const input = await crewSheetForMonth(db, mine.id, ZONE, JULY, LATER);
    expect(input.assignments.map((row) => row.personName)).toEqual(["Ana Reyes"]);
    expect(input.tips).toEqual([]);
  });
});
