import { and, eq, notInArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import {
  bookings,
  cards,
  interests,
  peopleWithRemoved,
  shops,
  tripDives,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema/index";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { MINUTE_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { departureInterest } from "@/test/interests";
import { planDiveOne, siteOfTrip } from "@/test/substrate-fixtures/db/trip-dives-test-fixtures";
import { noShowSalvage } from "./no-show";

const fileCtx = fileScopedShopContext();

async function context() {
  const { db, shop } = fileCtx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (candidate) => candidate.title === "Two-Tank Reef — Molasses & French",
  );
  if (!trip) throw new Error("seeded reef trip missing");
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("seeded staff missing");
  const [seat] = await getTripRoster(db, shop.id, trip.id);
  if (!seat) throw new Error("seeded booking missing");
  return {
    db,
    shop,
    trip,
    staffId: staff.person.id,
    bookingId: seat.booking.id,
    personId: seat.person.id,
    personName: seat.person.fullName,
    now: new Date(trip.startsAt.getTime() + 10 * MINUTE_MS),
  };
}

async function otherTenant(db: Awaited<ReturnType<typeof context>>["db"], now: Date, slug: string) {
  const [shop] = await db
    .insert(shops)
    .values({ name: "Other Reef", slug, timezone: "America/New_York" })
    .returning();
  if (!shop) throw new Error("other shop insert failed");
  const [stranger] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Someone Else" })
    .returning();
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Their Reef Run",
      startsAt: new Date(now.getTime() + 10 * MINUTE_MS),
      endsAt: new Date(now.getTime() + 4 * 60 * MINUTE_MS),
      capacity: 6,
    })
    .returning();
  if (!stranger || !trip) throw new Error("other tenant fixture failed");
  const [seat] = await db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId: shop.id, tripId: trip.id, personId: stranger.id })
    .returning();
  if (!seat) throw new Error("other tenant booking failed");
  return { shop, stranger, trip, seat };
}

/** One diver's offer, through the reader that answers every no-show at once. */
async function salvageFor(
  db: Parameters<typeof noShowSalvage>[0],
  { personId, ...rest }: { shopId: string; tripId: string; personId: string; now: Date },
) {
  const offer = (await noShowSalvage(db, { ...rest, personIds: [personId] })).get(personId);
  if (!offer) throw new Error("no offer for the diver who missed");
  return offer;
}

describe("noShowSalvage", () => {
  it("offers the wait list ahead of anything else, and counts only the uninvited", async () => {
    const { db, shop, trip, personId, now } = await context();
    const waiting = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(2);
    const [uninvited, invited] = waiting;
    if (!uninvited || !invited) throw new Error("seeded people missing");
    const ask = (personId: string, offeredAt?: Date) =>
      departureInterest({ shopId: shop.id, tripId: trip.id, personId, offeredAt });
    await db.insert(interests).values([ask(uninvited.id), ask(invited.id, now)]);

    expect(await salvageFor(db, { shopId: shop.id, tripId: trip.id, personId, now })).toEqual({
      kind: "waitlist",
      count: 1,
    });
  });

  it("falls back to a day the diver who missed could be put on instead", async () => {
    const { db, shop, trip, personId, now } = await context();
    const siteId = await siteOfTrip(db, trip.id);
    const [alternative] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: shop.id,
        title: "Second Reef Run",
        startsAt: new Date(trip.startsAt.getTime() + 24 * 60 * MINUTE_MS),
        endsAt: new Date(trip.startsAt.getTime() + 28 * 60 * MINUTE_MS),
        capacity: 8,
      })
      .returning();
    if (!alternative) throw new Error("alternative trip insert failed");
    await planDiveOne(db, [alternative.id], siteId);

    const offer = await salvageFor(db, { shopId: shop.id, tripId: trip.id, personId, now });
    expect(offer.kind).toBe("rebook");
    if (offer.kind !== "rebook") throw new Error("unreachable");
    expect(offer.departures.map((row) => row.tripId)).toContain(alternative.id);
  });

  /**
   * Dive-domain review of layer 8, F1: the "another day" named here is one
   * the diver who missed could book from the offer's link. A full day and a
   * private charter are dropped before the panel lists them.
   */
  it("offers only a day the diver who missed could book", async () => {
    const { db, shop, trip, personId, now } = await context();
    const siteId = await siteOfTrip(db, trip.id);
    const day = (hours: number, title: string) => ({
      shopId: shop.id,
      title,
      startsAt: new Date(trip.startsAt.getTime() + hours * 60 * MINUTE_MS),
      endsAt: new Date(trip.startsAt.getTime() + (hours + 4) * 60 * MINUTE_MS),
      capacity: 8,
    });
    const [alreadyOn, gated, open] = await db
      .insert(tripsWithDeleted)
      .values([day(20, "Booked Reef Run"), day(21, "Advanced Reef Run"), day(30, "Open Reef Run")])
      .returning();
    if (!alreadyOn || !gated || !open) throw new Error("alternative trip insert failed");
    await planDiveOne(db, [alreadyOn.id, gated.id, open.id], siteId);
    // They already hold a seat on one day…
    const rebooked = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: alreadyOn.id,
      personId: personId,
    });
    if (!rebooked.ok) throw new Error(`booking failed: ${rebooked.reason}`);
    // …and another asks a card they do not hold.
    await db.insert(cards).values({
      reviewedAt: nowDate(),
      reviewedByPersonId: personId,
      kind: "level",
      shopId: shop.id,
      personId: personId,
      agency: "padi",
      level: "open_water",
      identifier: "OW-SALVAGE-1",
      status: "verified",
    });
    await db.insert(tripRequirements).values({
      tripId: gated.id,
      shopId: shop.id,
      minimumCertificationLevel: "rescue",
    });

    const offer = await salvageFor(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: personId,
      now,
    });
    if (offer.kind !== "rebook") throw new Error(`expected a rebook offer, got ${offer.kind}`);
    const offered = offer.departures.map((row) => row.tripId);
    expect(offered).toContain(open.id);
    expect(offered).not.toContain(alreadyOn.id);
    expect(offered).not.toContain(gated.id);
  });

  /**
   * The walk asks `SALVAGE_STEP` days at a time and must still offer exactly what the one-at-a-time
   * walk did: the
   * first open day, then the next open one past a run of refusals that spans
   * the first step, in rank order. A full day never reaches the walk (the
   * board reads `hasSpace`), so the refusals here are a held seat and two
   * cards the diver lacks.
   */
  it("walks past refusals a step at a time and keeps the days in rank order", async () => {
    const { db, shop, trip, personId, now } = await context();
    const siteId = await siteOfTrip(db, trip.id);
    const day = (hours: number, title: string) => ({
      shopId: shop.id,
      title,
      startsAt: new Date(trip.startsAt.getTime() + hours * 60 * MINUTE_MS),
      endsAt: new Date(trip.startsAt.getTime() + (hours + 3) * 60 * MINUTE_MS),
      capacity: 8,
    });
    const [first, held, rescue, master, fifth] = await db
      .insert(tripsWithDeleted)
      .values([
        day(20, "Rank One Reef Run"),
        day(21, "Rank Two Reef Run"),
        day(22, "Rank Three Reef Run"),
        day(23, "Rank Four Reef Run"),
        day(24, "Rank Five Reef Run"),
      ])
      .returning();
    if (!first || !held || !rescue || !master || !fifth) throw new Error("trip insert failed");
    await planDiveOne(db, [first.id, held.id, rescue.id, master.id, fifth.id], siteId);
    // The pool is exactly these five: the shop's other days go private, which
    // the salvage board never reads.
    const pool = [first, held, rescue, master, fifth].map((row) => row.id);
    await db
      .update(tripsWithDeleted)
      .set({ isPrivate: true })
      .where(
        and(
          eq(tripsWithDeleted.shopId, shop.id),
          notInArray(tripsWithDeleted.id, [trip.id, ...pool]),
        ),
      );
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: held.id,
      personId,
    });
    if (!seat.ok) throw new Error(`booking failed: ${seat.reason}`);
    await db.insert(cards).values({
      reviewedAt: nowDate(),
      reviewedByPersonId: personId,
      kind: "level",
      shopId: shop.id,
      personId,
      agency: "padi",
      level: "open_water",
      identifier: "OW-SALVAGE-STEP",
      status: "verified",
    });
    await db.insert(tripRequirements).values([
      { tripId: rescue.id, shopId: shop.id, minimumCertificationLevel: "rescue" },
      { tripId: master.id, shopId: shop.id, minimumCertificationLevel: "rescue" },
    ]);

    const offer = await salvageFor(db, { shopId: shop.id, tripId: trip.id, personId, now });
    if (offer.kind !== "rebook") throw new Error(`expected a rebook offer, got ${offer.kind}`);
    expect(offer.departures.map((row) => row.tripId)).toEqual([first.id, fifth.id]);
  });

  /**
   * The desk asks once for every diver who missed. The board is shared; the days offered are still
   * each diver's
   * own, so a day one of them already holds a seat on is offered to the other.
   */
  it("answers every diver who missed at once, each with the days they could book", async () => {
    const { db, shop, trip, personId, now } = await context();
    const roster = await getTripRoster(db, shop.id, trip.id);
    const other = roster.find((seat) => seat.person.id !== personId)?.person.id;
    if (!other) throw new Error("expected a second seat on the reef trip");
    const siteId = await siteOfTrip(db, trip.id);
    const [alternative] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: shop.id,
        title: "Third Reef Run",
        startsAt: new Date(trip.startsAt.getTime() + 24 * 60 * MINUTE_MS),
        endsAt: new Date(trip.startsAt.getTime() + 28 * 60 * MINUTE_MS),
        capacity: 8,
      })
      .returning();
    if (!alternative) throw new Error("alternative trip insert failed");
    await planDiveOne(db, [alternative.id], siteId);
    const held = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: alternative.id,
      personId: other,
    });
    if (!held.ok) throw new Error(`booking failed: ${held.reason}`);

    const offers = await noShowSalvage(db, {
      shopId: shop.id,
      tripId: trip.id,
      personIds: [personId, other, personId],
      now,
    });
    expect([...offers.keys()].sort()).toEqual([personId, other].sort());
    const days = (id: string) => {
      const offer = offers.get(id);
      return offer?.kind === "rebook" ? offer.departures.map((row) => row.tripId) : [];
    };
    expect(days(personId)).toContain(alternative.id);
    expect(days(other)).not.toContain(alternative.id);
  });

  it("says there is nothing rather than inventing an offer", async () => {
    const { db, shop, trip, personId, now } = await context();
    // Nothing else on this shop's board shares the reef trip's site or course.
    await db
      .update(tripsWithDeleted)
      .set({ courseId: null })
      .where(eq(tripsWithDeleted.id, trip.id));
    await db.update(tripDives).set({ diveSiteId: null }).where(eq(tripDives.tripId, trip.id));
    expect(await salvageFor(db, { shopId: shop.id, tripId: trip.id, personId, now })).toEqual({
      kind: "none",
    });
  });

  /**
   * **The `tripId` is caller-supplied and fans out**, which is what makes this
   * the reader worth pinning: it is spent on a wait-list read and then on the
   * board, so a scope dropped anywhere along that path hands one shop the
   * names another shop is holding. Nothing, not a count — a salvage offer that
   * said "1 waiting" about somebody else's list would send a staffer after a
   * diver they have no relationship with.
   */
  it("never counts another shop's wait list", async () => {
    const { db, shop, personId, now } = await context();
    const {
      shop: other,
      stranger,
      trip: theirTrip,
    } = await otherTenant(db, now, "other-reef-salvage");
    await db
      .insert(interests)
      .values(departureInterest({ shopId: other.id, tripId: theirTrip.id, personId: stranger.id }));

    expect(await salvageFor(db, { shopId: shop.id, tripId: theirTrip.id, personId, now })).toEqual({
      kind: "none",
    });
  });
});
