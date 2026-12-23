import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDepartureInterestForTrip, listDepartureInterests } from "@/db/bookings/interests";
import type { AppDb } from "@/db/client";
import { bookings, interests, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { getTripRoster, listTripDiverContacts } from "./trips-manifest";

const OTHER_SHOP = "00000000-0000-0000-0000-000000000000";

/**
 * Booking uuids chosen so the pair's ordering by `id` is known and opposite on
 * the two departures the tie-break test seats — the whole point being that the
 * answer must not depend on them.
 */
const LOW_BOOKING_ID = "11111111-1111-4111-8111-111111111111";
const HIGH_BOOKING_ID = "99999999-9999-4999-8999-999999999999";
const OTHER_LOW_BOOKING_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_HIGH_BOOKING_ID = "88888888-8888-4888-8888-888888888888";

let seq = 0;

async function makeDiver(
  db: AppDb,
  shopId: string,
  opts: { deleted?: boolean; name?: string } = {},
) {
  seq += 1;
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({
      shopId,
      fullName: opts.name ?? `Diver ${seq}`,
      email: `diver.${seq}@bluemantis.dive`,
      deletedAt: opts.deleted ? new Date("2026-06-01T00:00:00Z") : null,
    })
    .returning({
      id: peopleWithRemoved.id,
      fullName: peopleWithRemoved.fullName,
      email: peopleWithRemoved.email,
    });
  if (!person) throw new Error("failed to insert diver");
  return person;
}

/**
 * Two seeded departures of the demo shop. Which two does not matter: every
 * assertion below is about rows this file adds, so the seeded bookings are
 * filtered out by person id rather than assumed absent.
 */
async function twoTrips(db: AppDb, shopId: string) {
  const rows = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.shopId, shopId))
    .limit(2);
  const [a, b] = rows;
  if (!a || !b) throw new Error("expected the seeded shop to have two departures");
  return [a.id, b.id] as const;
}

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("getTripRoster", () => {
  it("lists every non-canceled seat, oldest first, with its person", async () => {
    const { db, shop } = ctx;
    const [trip] = await twoTrips(db, shop.id);
    const booked = await makeDiver(db, shop.id);
    const checkedIn = await makeDiver(db, shop.id);
    const noShow = await makeDiver(db, shop.id);
    const cancelled = await makeDiver(db, shop.id);
    // Checked in is a `booked` seat with the trail's arrival, not a status
    // of its own; the roster says it as `checkedIn`.
    for (const [person, status, arrived] of [
      [booked, "booked", false],
      [checkedIn, "booked", true],
      [noShow, "no_show", false],
      [cancelled, "cancelled", false],
    ] as const) {
      const [seat] = await db
        .insert(bookings)
        .values({ bookedAs: "diver", shopId: shop.id, tripId: trip, personId: person.id, status })
        .returning({ id: bookings.id });
      if (!seat) throw new Error("failed to insert seat");
      if (arrived) await markArrived(db, seat.id);
    }

    const ours = new Set([booked.id, checkedIn.id, noShow.id, cancelled.id]);
    const roster = (await getTripRoster(db, shop.id, trip)).filter((row) =>
      ours.has(row.person.id),
    );
    expect(roster.map((row) => [row.person.id, row.booking.status, row.checkedIn])).toEqual([
      [booked.id, "booked", false],
      [checkedIn.id, "booked", true],
      [noShow.id, "no_show", false],
    ]);
    expect(roster.every((row) => row.booking.tripId === trip)).toBe(true);
  });

  /**
   * **A same-instant tie is the ordinary case, not a contrivance**. `createBooking` stamps
   * `nowDate()`, the harness freezes it, and two
   * divers seated back to back in one spec therefore share `created_at` to the
   * millisecond by construction. The old tie-break was `bookings.id`, a
   * `defaultRandom()` uuid: one answer per database, a different answer in the
   * next freshly seeded one, and the index of this array is the 01/02 a crew
   * counts down at the rail.
   *
   * The uuids below are **handed in rather than generated**, and the diver who
   * must sort first is given the *higher* one. A test that lets
   * `defaultRandom()` pick agrees with the bug half the time.
   *
   * The names are accented on purpose: `Ángel` sorts before `Zoe` under the
   * ICU collation `people.full_name` carries
   * (the baseline migration's collation block) and *after* it under the
   * byte order PGlite would otherwise default to, so this also pins that the
   * roster inherits the collation without naming it
   * (`src/db/platform/name-collation.test.ts` owns that property itself).
   */
  /**
   * **Two divers of the same name on one boat** — the case the docblock keeps
   * `asc(bookings.id)` for, and which nothing exercised.
   *
   * A father and son, or two unrelated regulars: ordinary, and precisely when
   * an unstable number does damage, because the name no longer disambiguates
   * the row either. Read twice, because "total order" is the claim and one read
   * cannot tell a total order from a lucky heap.
   */
  it("falls through to the booking id for two divers of the same name", async () => {
    const { db, shop } = ctx;
    const [trip] = await twoTrips(db, shop.id);
    const seatedAt = nowDate();

    for (const bookingId of [HIGH_BOOKING_ID, LOW_BOOKING_ID]) {
      const person = await makeDiver(db, shop.id, { name: "John Smith" });
      await db.insert(bookings).values({
        bookedAs: "diver",
        id: bookingId,
        shopId: shop.id,
        tripId: trip,
        personId: person.id,
        createdAt: seatedAt,
      });
    }

    // Filtered to this test's own pair: the departure carries seeded bookings
    // too, and what is under test is the order of the two that tie.
    const mine = new Set<string>([LOW_BOOKING_ID, HIGH_BOOKING_ID]);
    const idsOf = async () =>
      (await getTripRoster(db, shop.id, trip))
        .map((row) => row.booking.id)
        .filter((id) => mine.has(id));

    expect(await idsOf()).toEqual([LOW_BOOKING_ID, HIGH_BOOKING_ID]);
    // The same sequence on a second read, which is what "total order" means.
    expect(await idsOf()).toEqual([LOW_BOOKING_ID, HIGH_BOOKING_ID]);
  });

  it("breaks a same-instant tie on the diver's name, whichever way the uuids fall", async () => {
    const { db, shop } = ctx;
    const [tripA, tripB] = await twoTrips(db, shop.id);
    // The instant `createBooking` would stamp under the frozen test clock.
    const seatedAt = nowDate();
    const ours = new Set<string>();

    const seatPair = async (tripId: string, ids: readonly [string, string]) => {
      const [angelId, zoeId] = ids;
      for (const [name, bookingId] of [
        ["Ángel Ferrer", angelId],
        ["Zoe Adler", zoeId],
      ] as const) {
        const person = await makeDiver(db, shop.id, { name });
        ours.add(person.id);
        await db.insert(bookings).values({
          bookedAs: "diver",
          id: bookingId,
          shopId: shop.id,
          tripId,
          personId: person.id,
          createdAt: seatedAt,
        });
      }
    };

    const namesOn = async (tripId: string) =>
      (await getTripRoster(db, shop.id, tripId))
        .filter((row) => ours.has(row.person.id))
        .map((row) => row.person.fullName);

    // Ángel holds the higher uuid here and the lower one on the other boat.
    await seatPair(tripA, [HIGH_BOOKING_ID, LOW_BOOKING_ID]);
    await seatPair(tripB, [OTHER_LOW_BOOKING_ID, OTHER_HIGH_BOOKING_ID]);

    expect(await namesOn(tripA)).toEqual(["Ángel Ferrer", "Zoe Adler"]);
    expect(await namesOn(tripB)).toEqual(["Ángel Ferrer", "Zoe Adler"]);
    // Read again: an order that is a property of the rows does not move.
    expect(await namesOn(tripA)).toEqual(["Ángel Ferrer", "Zoe Adler"]);
  });

  /**
   * The failure path of the fix above: the name is the *tie-break*, never the
   * key. A roster is oldest-seat-first, and a diver seated at the counter this
   * morning does not jump ahead of the one who booked in March by being called
   * Adler.
   */
  it("keeps seat time above the name, so a later seat does not jump the queue", async () => {
    const { db, shop } = ctx;
    const [trip] = await twoTrips(db, shop.id);
    const early = await makeDiver(db, shop.id, { name: "Zoe Adler" });
    const late = await makeDiver(db, shop.id, { name: "Ángel Ferrer" });
    await db.insert(bookings).values({
      bookedAs: "diver",
      shopId: shop.id,
      tripId: trip,
      personId: early.id,
      createdAt: new Date("2026-03-02T10:00:00.000Z"),
    });
    await db.insert(bookings).values({
      bookedAs: "diver",
      shopId: shop.id,
      tripId: trip,
      personId: late.id,
      createdAt: new Date("2026-07-21T09:00:00.000Z"),
    });

    const ours = new Set([early.id, late.id]);
    const roster = (await getTripRoster(db, shop.id, trip)).filter((row) =>
      ours.has(row.person.id),
    );
    expect(roster.map((row) => row.person.fullName)).toEqual(["Zoe Adler", "Ángel Ferrer"]);
  });

  /**
   * **The accepted cost, pinned** (H-20260916-tiebreaker-user-visible-list). Filling in a walk-up's
   * real name re-orders that diver inside their own same-instant group, so a
   * sheet printed before the edit and the screen after it disagree about which
   * body is which line. The owner ruled that this is the price of a
   * name-ordered rail and that no monotonic seat number is added. This test
   * fails if someone swaps the name for a sequence without revisiting that
   * ruling.
   */
  it("re-orders a renamed diver inside their own tie group, as ruled", async () => {
    const { db, shop } = ctx;
    const [trip] = await twoTrips(db, shop.id);
    const seatedAt = nowDate();
    const ours = new Set<string>();
    const ids = new Map<string, string>();

    for (const name of ["Chidi Okafor", "Zoe Adler", "Unnamed diver"]) {
      const person = await makeDiver(db, shop.id, { name });
      ours.add(person.id);
      ids.set(name, person.id);
      await db.insert(bookings).values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: trip,
        personId: person.id,
        createdAt: seatedAt,
      });
    }

    const namesOnBoard = async () =>
      (await getTripRoster(db, shop.id, trip))
        .filter((row) => ours.has(row.person.id))
        .map((row) => row.person.fullName);

    expect(await namesOnBoard()).toEqual(["Chidi Okafor", "Unnamed diver", "Zoe Adler"]);

    // The desk puts the real name on the walk-up after the sheet is printed.
    const walkUp = ids.get("Unnamed diver");
    if (!walkUp) throw new Error("walk-up not seated");
    await db
      .update(peopleWithRemoved)
      .set({ fullName: "Ana Ruiz" })
      .where(eq(peopleWithRemoved.id, walkUp));

    expect(await namesOnBoard()).toEqual(["Ana Ruiz", "Chidi Okafor", "Zoe Adler"]);
  });

  it("answers nothing for another shop's id, even with a real trip id", async () => {
    const { db, shop } = ctx;
    const [trip] = await twoTrips(db, shop.id);
    const diver = await makeDiver(db, shop.id);
    await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId: trip, personId: diver.id });
    expect(await getTripRoster(db, OTHER_SHOP, trip)).toEqual([]);
  });
});

describe("listTripDiverContacts", () => {
  it("names the live people holding active seats, and nobody else", async () => {
    const { db, shop } = ctx;
    const [trip] = await twoTrips(db, shop.id);
    const holder = await makeDiver(db, shop.id);
    // A text goes to the seat's phone in the diver's own language.
    await db
      .update(peopleWithRemoved)
      .set({ phone: "+13055550199", locale: "es-ES" })
      .where(eq(peopleWithRemoved.id, holder.id));
    const cancelled = await makeDiver(db, shop.id);
    const deleted = await makeDiver(db, shop.id, { deleted: true });
    const [held] = await db
      .insert(bookings)
      .values([
        { bookedAs: "diver", shopId: shop.id, tripId: trip, personId: holder.id },
        {
          bookedAs: "diver",
          shopId: shop.id,
          tripId: trip,
          personId: cancelled.id,
          status: "cancelled",
        },
        { bookedAs: "diver", shopId: shop.id, tripId: trip, personId: deleted.id },
      ])
      .returning({ id: bookings.id });

    const contacts = await listTripDiverContacts(db, shop.id, trip);
    // The seat comes with the contact: a conditions-hold retry is keyed and
    // bound by it, never by the address.
    expect(contacts).toContainEqual({
      bookingId: held?.id,
      fullName: holder.fullName,
      email: holder.email,
      phone: "+13055550199",
      locale: "es-ES",
    });
    expect(contacts.map((c) => c.email)).not.toContain(cancelled.email);
    expect(contacts.map((c) => c.email)).not.toContain(deleted.email);
    expect(await listTripDiverContacts(db, OTHER_SHOP, trip)).toEqual([]);
  });
});

describe("the departure interests", () => {
  const ask = (shopId: string, tripId: string, personId: string, askedAt?: Date) =>
    ({
      shopId,
      tripId,
      personId,
      scope: "departure",
      askedBy: "diver",
      partySize: 1,
      askedAt,
    }) as const;

  it("stays outside the roster and reads oldest first", async () => {
    const { db, shop } = ctx;
    const [trip] = await twoTrips(db, shop.id);
    const first = await makeDiver(db, shop.id);
    const second = await makeDiver(db, shop.id);
    await db
      .insert(interests)
      .values(ask(shop.id, trip, first.id, new Date("2020-01-01T00:00:00Z")));
    await db
      .insert(interests)
      .values(ask(shop.id, trip, second.id, new Date("2020-02-01T00:00:00Z")));

    const waiting = (await listDepartureInterests(db, shop.id, trip)).filter((row) =>
      [first.id, second.id].includes(row.person?.id ?? ""),
    );
    expect(waiting.map((row) => row.person?.id)).toEqual([first.id, second.id]);
    const rosterIds = (await getTripRoster(db, shop.id, trip)).map((row) => row.person.id);
    expect(rosterIds).not.toContain(first.id);
    expect(await listDepartureInterests(db, OTHER_SHOP, trip)).toEqual([]);
  });

  it("resolves one interest only under its own trip and shop", async () => {
    const { db, shop } = ctx;
    const [trip, otherTrip] = await twoTrips(db, shop.id);
    const diver = await makeDiver(db, shop.id);
    const [interest] = await db
      .insert(interests)
      .values(ask(shop.id, trip, diver.id))
      .returning({ id: interests.id });
    if (!interest) throw new Error("failed to insert interest");

    const found = await getDepartureInterestForTrip(db, {
      shopId: shop.id,
      tripId: trip,
      interestId: interest.id,
    });
    expect(found?.interest.id).toBe(interest.id);
    expect(found?.person?.id).toBe(diver.id);
    expect(
      await getDepartureInterestForTrip(db, {
        shopId: shop.id,
        tripId: otherTrip,
        interestId: interest.id,
      }),
    ).toBeNull();
    expect(
      await getDepartureInterestForTrip(db, {
        shopId: OTHER_SHOP,
        tripId: trip,
        interestId: interest.id,
      }),
    ).toBeNull();
    expect(
      await getDepartureInterestForTrip(db, {
        shopId: shop.id,
        tripId: trip,
        interestId: OTHER_SHOP,
      }),
    ).toBeNull();
  });
});
