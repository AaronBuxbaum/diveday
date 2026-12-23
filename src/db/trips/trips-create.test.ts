import { describe, expect, it } from "vitest";
import { courses, shops } from "@/db/schema";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { createTripLens } from "@/features/trips/trip-lenses";
import { fileScopedShopContext } from "@/test/db";
import { createTrip } from "./trips-create";

const ctx = fileScopedShopContext();

/**
 * **A departure may only sail on a hull its own shop owns**.
 *
 * `createTrip` refused a `diveSiteId` and a `courseId` belonging to another
 * shop, and wrote `boatId` straight through unread. `trips.boat_id`'s foreign
 * key is `references(() => boats.id)` — global, no shop in it — and the board
 * parses the field as a bare `z.uuid()`, so submitting a competitor's boat id
 * was one devtools edit on a `<select>`.
 *
 * Everything downstream of that is cross-tenant: the other shop's vessel name
 * renders on this board's card, the row travels in this shop's export bundle,
 * and the other shop deleting the hull reaches into this shop's departure.
 */
describe("a departure's assigned hull", () => {
  it("is refused when the boat belongs to another shop", async () => {
    const { db, shop } = ctx;
    // A second shop in the same database, so the boat id is real and only its
    // owner is wrong.
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-hull", timezone: "America/New_York" })
      .returning({ id: shops.id });
    const theirBoat = await createBoat(db, {
      shopId: other.id,
      name: "Their Reef Runner",
      capacity: 6,
    });

    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Morning Reef Dive",
      startsAt: new Date("2026-09-01T12:00:00Z"),
      endsAt: new Date("2026-09-01T16:00:00Z"),
      capacity: 6,
      plannedDives: 2,
      diveMode: "boat",
      boatId: theirBoat.id,
    });

    // Refused outright rather than written with the boat dropped: a departure
    // naming a hull the staffer cannot have meant is not a departure to save.
    expect(trip).toBeNull();
  });

  it("accepts the shop's own hull", async () => {
    const { db, shop } = ctx;
    const ours = await createBoat(db, { shopId: shop.id, name: "Our Reef Runner", capacity: 6 });

    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Morning Reef Dive",
      startsAt: new Date("2026-09-01T12:00:00Z"),
      endsAt: new Date("2026-09-01T16:00:00Z"),
      capacity: 6,
      plannedDives: 2,
      diveMode: "boat",
      boatId: ours.id,
    });

    expect(trip?.boatId).toBe(ours.id);
  });

  it("is unaffected when no hull is named", async () => {
    // Most departures. A shore dive and an unassigned boat departure both
    // arrive here as no id, and neither has anything to validate.
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Shore Dive",
      startsAt: new Date("2026-09-01T12:00:00Z"),
      endsAt: new Date("2026-09-01T14:00:00Z"),
      capacity: 6,
      plannedDives: 1,
      diveMode: "shore",
    });

    expect(trip).not.toBeNull();
    expect(trip?.boatId).toBeNull();
  });
});

describe("course-owned departure pricing", () => {
  it("does not store a separate trip fee when the selected course has a catalog price", async () => {
    const { db, shop } = ctx;
    const [course] = await db
      .insert(courses)
      .values({ shopId: shop.id, title: "Priced course", slug: "priced-course", priceCents: 27500 })
      .returning();
    const trip = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      title: "Priced course session",
      startsAt: new Date("2030-09-01T12:00:00Z"),
      endsAt: new Date("2030-09-01T16:00:00Z"),
      capacity: 6,
      plannedDives: 2,
      priceCents: 15000,
    });
    expect(trip?.priceCents).toBeNull();
  });

  it("keeps a trip fee for an unpriced course and for an ordinary departure", async () => {
    const { db, shop } = ctx;
    const [course] = await db
      .insert(courses)
      .values({
        shopId: shop.id,
        title: "Unpriced course",
        slug: "unpriced-course",
        priceCents: null,
      })
      .returning();
    const courseTrip = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      title: "Unpriced course session",
      startsAt: new Date("2030-09-02T12:00:00Z"),
      endsAt: new Date("2030-09-02T16:00:00Z"),
      capacity: 6,
      plannedDives: 2,
      priceCents: 15000,
    });
    const ordinaryTrip = await createTrip(db, {
      shopId: shop.id,
      title: "Ordinary departure",
      startsAt: new Date("2030-09-03T12:00:00Z"),
      endsAt: new Date("2030-09-03T16:00:00Z"),
      capacity: 6,
      priceCents: 15000,
    });
    expect(courseTrip?.priceCents).toBe(15000);
    expect(ordinaryTrip?.priceCents).toBe(15000);
  });
});

/** A new departure carries exactly the trip tag the shop chose, and none when it chose none. */
describe("the trip tag a new departure starts with", () => {
  const morning = (day: string) => new Date(`${day}T13:00:00.000Z`);

  it("writes the tag the shop chose", async () => {
    const { db, shop } = ctx;
    const own = await createTripLens(db, shop.id, "Easygoing reef");
    if (!own) throw new Error("lens not created");
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Reef morning",
      startsAt: morning("2030-07-15"),
      endsAt: new Date("2030-07-15T17:00:00.000Z"),
      capacity: 6,
      lensId: own.id,
    });
    expect(trip?.lensId).toBe(own.id);
  });

  it("leaves the tag blank when the shop chose none", async () => {
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Reef morning",
      startsAt: morning("2030-07-15"),
      endsAt: new Date("2030-07-15T17:00:00.000Z"),
      capacity: 6,
    });
    expect(trip?.lensId).toBeNull();
  });
});
