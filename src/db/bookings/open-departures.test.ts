import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { upsertTripRequirements } from "@/db/boarding/readiness";
import { tripAdmissionFor, tripAdmissionsFor } from "@/db/bookings/bookings";
import {
  bookings,
  cards,
  courses,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { DAY_MS, HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import { departureOpenToDiver, departuresOpenToDivers } from "./open-departures";

const ctx = fileScopedShopContext();

async function departure(
  title: string,
  extra: Partial<typeof tripsWithDeleted.$inferInsert> = {},
  days = 20,
) {
  const startsAt = new Date(nowMs() + days * DAY_MS);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 2,
    plannedDives: 1,
  });
  if (!trip) throw new Error(`createTrip refused ${title}`);
  if (Object.keys(extra).length > 0)
    await ctx.db.update(tripsWithDeleted).set(extra).where(eq(tripsWithDeleted.id, trip.id));
  return trip.id;
}

async function diver(fullName: string, shopId = ctx.shop.id) {
  const [person] = await ctx.db
    .insert(peopleWithRemoved)
    .values({ shopId, fullName })
    .returning({ id: peopleWithRemoved.id });
  if (!person) throw new Error("person insert failed");
  return person.id;
}

const levelCard = (personId: string, level: "open_water" | "rescue", shopId = ctx.shop.id) =>
  ctx.db.insert(cards).values({
    kind: "level",
    shopId,
    personId,
    agency: "padi",
    level,
    identifier: `${level}-${personId.slice(0, 8)}`,
    status: "verified",
    reviewedAt: nowDate(),
    reviewedByPersonId: personId,
  });

const askRescue = (tripId: string, shopId = ctx.shop.id) =>
  upsertTripRequirements(ctx.db, {
    shopId,
    tripId,
    requiresWaiver: false,
    minimumCertificationLevel: "rescue",
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  });

const seat = (
  tripId: string,
  personId: string,
  status: "booked" | "cancelled" | "no_show" = "booked",
) =>
  ctx.db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId: ctx.shop.id, tripId, personId, status });

const openFor = async (tripIds: string[], personIds: string[], shopId = ctx.shop.id) => {
  const open = await departuresOpenToDivers(ctx.db, { shopId, tripIds, personIds });
  return personIds.map((id) => tripIds.map((tripId) => open.get(id)?.has(tripId) ?? false));
};

describe("departuresOpenToDivers", () => {
  it("answers each diver and departure on its own", async () => {
    const [ada, ben] = [await diver("Ada Open"), await diver("Ben Open")];
    const free = await departure("Free");
    const seated = await departure("Ada is on it");
    await seat(seated, ada);
    const released = await departure("Ada's seat was released");
    await seat(released, ada, "cancelled");
    const missed = await departure("Ada was marked a no-show");
    await seat(missed, ada, "no_show");
    const full = await departure("Full", { capacity: 1 });
    await seat(full, await diver("Someone Else"));
    const divers = await departure("No diver seat left", { capacity: 4, diverCapacity: 1 });
    await seat(divers, await diver("Another Diver"));
    const held = await departure("On a hold", { conditionsHold: true });
    const charter = await departure("Private", { isPrivate: true });
    const off = await departure("Deleted", { deletedAt: nowDate() });
    const gone = await departure("Already left", {}, -1);

    const asked = [free, seated, released, missed, full, divers, held, charter, off, gone];
    const [adas, bens] = await openFor(asked, [ada, ben]);
    expect(adas).toEqual([true, false, true, true, false, false, false, false, false, false]);
    expect(bens).toEqual([true, true, true, true, false, false, false, false, false, false]);
    for (const [index, tripId] of asked.entries()) {
      expect(
        await departureOpenToDiver(ctx.db, { shopId: ctx.shop.id, tripId, personId: ada }),
      ).toBe(adas?.[index]);
    }
  });

  it("asks a course session for its instructor, its ratio and its own card", async () => {
    const [carded, lapsed, uncarded] = [
      await diver("Cara Carded"),
      await diver("Lou Lower"),
      await diver("Una Uncarded"),
    ];
    await levelCard(carded, "rescue");
    await levelCard(lapsed, "open_water");
    const [instructor] = await ctx.db
      .select({ id: personRoles.personId })
      .from(personRoles)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, personRoles.personId))
      .where(
        and(
          eq(personRoles.role, "instructor"),
          eq(peopleWithRemoved.shopId, ctx.shop.id),
          isNull(peopleWithRemoved.deletedAt),
        ),
      )
      .orderBy(personRoles.personId)
      .limit(1);
    if (!instructor) throw new Error("seeded instructor missing");
    const course = async (title: string, values: Partial<typeof courses.$inferInsert>) => {
      const [row] = await ctx.db
        .insert(courses)
        .values({
          shopId: ctx.shop.id,
          title,
          slug: title.toLowerCase(),
          agency: "padi",
          ...values,
        })
        .returning({ id: courses.id });
      if (!row) throw new Error("course insert failed");
      return row.id;
    };
    const rescue = await course("Openrescue", { minimumCertificationLevel: "rescue" });
    const intro = await course("Openintro", { isIntroCourse: true });
    const teach = (tripId: string) =>
      ctx.db.insert(tripAssignments).values({
        shopId: ctx.shop.id,
        tripId,
        personId: instructor.id,
        tripRole: "instructor",
      });
    const taught = await departure("Rescue, taught", { courseId: rescue, capacity: 12 });
    await teach(taught);
    const untaught = await departure("Rescue, nobody teaching", { courseId: rescue, capacity: 12 });
    const try4 = await departure("Intro at its ratio", { courseId: intro, capacity: 12 });
    await teach(try4);
    for (const name of ["One", "Two", "Three", "Four"]) await seat(try4, await diver(name));
    const open = () => openFor([taught, untaught, try4], [carded, lapsed, uncarded]);
    expect(await open()).toEqual([
      [true, false, false],
      [false, false, false],
      [false, false, false],
    ]);
    await ctx.db
      .update(bookings)
      .set({ participantType: "rider" })
      .where(eq(bookings.tripId, try4));
    expect((await open()).map((days) => days[2])).toEqual([true, true, true]);
  });

  it("answers nothing for another shop's departure, and reads no card filed elsewhere", async () => {
    const { shop: other, person, trip, booking } = await otherShop(ctx.db);
    await askRescue(trip.id, other.id);
    await levelCard(person.id, "open_water", other.id);
    await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id));
    const ours = await diver("Ada Ours");
    await levelCard(ours, "open_water");
    const tripId = await departure("Ours");
    await askRescue(tripId);
    expect(await openFor([tripId, trip.id], [ours, person.id])).toEqual([
      [false, false],
      [true, false],
    ]);
    expect(await openFor([tripId, trip.id], [ours, person.id], other.id)).toEqual([
      [false, true],
      [false, false],
    ]);
  });
});

describe("tripAdmissionsFor", () => {
  it("gives every seeded departure and diver the sale's own answer", async () => {
    const { db, shop } = ctx;
    const departures = await db
      .select({ id: trips.id, courseId: trips.courseId, startsAt: trips.startsAt })
      .from(trips)
      .where(eq(trips.shopId, shop.id));
    const demanding = await departure("Rescue only");
    await askRescue(demanding);
    const byDate = departures.sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime());
    const asked = [
      { id: demanding, courseId: null, startsAt: new Date(nowMs() + 20 * DAY_MS) },
      ...byDate.slice(0, 12),
    ];
    const held = await db
      .selectDistinct({ id: cards.personId })
      .from(cards)
      .where(and(eq(cards.shopId, shop.id), isNull(cards.deletedAt)))
      .orderBy(cards.personId)
      .limit(8);
    const people = [...held.map((row) => row.id), await diver("Nobody Knows")];
    const seats = asked.flatMap((trip) => people.map((personId) => ({ personId, trip })));
    const batched = await tripAdmissionsFor(db, shop.id, seats);
    const single = [];
    for (const { personId, trip } of seats) {
      single.push(
        await tripAdmissionFor(db, {
          shopId: shop.id,
          trip,
          person: { id: personId },
          identityUnconfirmed: false,
        }),
      );
    }
    expect(batched).toEqual(single);
    expect(new Set(batched.map((answer) => answer.admitted))).toEqual(new Set([true, false]));
  });
});
