import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved, personRoles } from "@/db/schema";
import { callTripBlowout } from "@/db/trips/blowouts";
import { setTripCrew } from "@/db/trips/trips-crew";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { seatDiver } from "@/features/bookings/seat-diver";
import { fileScopedShopContext } from "@/test/db";
import { manifestOpenOn } from "@/test/open-manifest";

const ctx = fileScopedShopContext();

/**
 * Which writes announce a manifest change.
 *
 * The seam (`publishManifestEvent`) drives all three refresh triggers — the
 * revision an open page asks for, the offline snapshot save it provokes, and Web Push. Before this,
 * only writes made *on the manifest page itself* published, so push told a
 * captain about their own edits and nothing else. These four are the writes
 * that change the roster from somewhere else while a captain is walking to the
 * boat (ADR 20260804-manifest-web-push, decision 1).
 *
 * Heard by a manifest open on the departure: what matters is that each writer
 * announces, not how the announcement travels.
 */
async function context() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const trip = trips.find((candidate) => candidate.title === "Two-Tank Reef — Molasses & French");
  if (!trip) throw new Error("expected seeded trip missing");
  const [staff] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  if (!staff) throw new Error("expected a seeded staff person");
  return {
    db,
    shop,
    trip,
    staffId: staff.id,
    manifest: await manifestOpenOn(db, shop.id, trip.id),
  };
}

describe("writes that announce a manifest change", () => {
  it("announces when a diver is seated", async () => {
    // The archetypal case: a walk-in seated at the counter while the captain
    // is already on the dock.
    const { db, shop, trip, staffId, manifest } = await context();

    const outcome = await seatDiver(db, {
      participantType: "diver",
      shopId: shop.id,
      tripId: trip.id,
      actorPersonId: staffId,
      diver: { fullName: "Walk-In Wanda", email: "wanda@example.com" },
      entry: "roster",
      refusals: "coarse",
    });
    expect(outcome.ok).toBe(true);

    expect(await manifest.refreshes()).toBeGreaterThan(0);
  });

  it("announces when a booking is canceled", async () => {
    const { db, shop, trip, manifest } = await context();
    const [booking] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.tripId, trip.id))
      .limit(1);
    if (!booking) throw new Error("expected a seeded booking");

    await cancelBooking(db, shop.id, booking.id);

    expect(await manifest.refreshes()).toBeGreaterThan(0);
  });

  it("does not announce when the cancel matched nothing", async () => {
    // A miss changed no roster, so it must not spend the coalescing budget or
    // wake a phone.
    const { db, shop, manifest } = await context();
    await cancelBooking(db, shop.id, "11111111-1111-1111-1111-111111111111");
    expect(await manifest.refreshes()).toBe(0);
  });

  it("announces when the crew changes", async () => {
    const { db, shop, trip, staffId, manifest } = await context();
    await setTripCrew(db, shop.id, trip.id, [staffId]);
    expect(await manifest.refreshes()).toBeGreaterThan(0);
  });

  it("does not announce when a crew change was refused", async () => {
    // A tripId that isn't this shop's changes nothing — `setTripCrew` returns
    // false, and a refusal must stay silent.
    const { db, shop, staffId } = await context();
    const unknown = "11111111-1111-1111-1111-111111111111";
    const elsewhere = await manifestOpenOn(db, shop.id, unknown);
    const refused = await setTripCrew(db, shop.id, unknown, [staffId]);
    expect(refused).toBe(false);
    expect(await elsewhere.refreshes()).toBe(0);
  });

  it("announces when the departure is blown out", async () => {
    const { db, shop, trip, staffId, manifest } = await context();
    const outcome = await callTripBlowout(db, {
      shopId: shop.id,
      tripId: trip.id,
      calledByPersonId: staffId,
    });
    expect(outcome.ok).toBe(true);
    expect(await manifest.refreshes()).toBeGreaterThan(0);
  });
});
