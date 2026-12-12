import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { tripDives, tripsWithDeleted } from "@/db/schema";
import { listDiveSites } from "@/db/sites/dive-sites";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import { basePatch, revisionOf } from "./trip-revision.test-support";
import { createTrip, editTrip } from "./trips";
import { normalizedDiveDrafts, replaceTripDives } from "./trips-create";

const ctx = fileScopedShopContext();

describe("trips_revision_follows_the_clock", () => {
  async function departure() {
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Revision — the trigger's boat",
      startsAt: new Date("2030-09-05T12:00:00.000Z"),
      endsAt: new Date("2030-09-05T16:00:00.000Z"),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("trip not created");
    return { db, shop, trip };
  }

  it("bumps for a plain write that moves starts_at", async () => {
    const { db, shop, trip } = await departure();
    expect(trip.revision).toBe(0);

    await db
      .update(tripsWithDeleted)
      .set({ startsAt: new Date("2030-09-05T13:00:00.000Z") })
      .where(eq(tripsWithDeleted.id, trip.id));

    expect(await revisionOf(db, shop.id, trip.id)).toBe(1);
  });

  it("leaves it alone for a write that changes neither time", async () => {
    const { db, shop, trip } = await departure();

    await db
      .update(tripsWithDeleted)
      .set({ title: "Revision — retitled by hand", startsAt: trip.startsAt })
      .where(eq(tripsWithDeleted.id, trip.id));

    expect(await revisionOf(db, shop.id, trip.id)).toBe(0);
  });

  it("leaves it alone when only ends_at moves, as H-20260904-reef-go-all-way (b) decided", async () => {
    const { db, shop, trip } = await departure();

    await db
      .update(tripsWithDeleted)
      .set({ endsAt: new Date("2030-09-05T17:00:00.000Z") })
      .where(eq(tripsWithDeleted.id, trip.id));

    expect(await revisionOf(db, shop.id, trip.id)).toBe(0);
  });

  it("rises when one save moves the time and swaps a site", async () => {
    const { db, shop, trip } = await departure();
    const [first, second] = await listDiveSites(db, shop.id);
    if (!first || !second) throw new Error("seeded shop needs two dive sites");

    await editTrip(db, shop.id, trip.id, {
      ...basePatch(trip),
      startsAt: new Date("2030-09-05T14:00:00.000Z"),
      endsAt: new Date("2030-09-05T18:00:00.000Z"),
      dives: [{ diveSiteId: first.id }, { diveSiteId: second.id }],
    });

    expect(await revisionOf(db, shop.id, trip.id)).toBeGreaterThan(0);
  });

  it("rises when the dive list is replaced with different sites, and not when it is the same", async () => {
    const { db, shop, trip } = await departure();
    const [first, second] = await listDiveSites(db, shop.id);
    if (!first || !second) throw new Error("seeded shop needs two dive sites");
    const plan = (siteId: string) => normalizedDiveDrafts(1, [{ diveSiteId: siteId }]);

    await replaceTripDives(db, shop.id, trip.id, plan(first.id));
    const before = (await revisionOf(db, shop.id, trip.id)) ?? 0;
    await replaceTripDives(db, shop.id, trip.id, plan(first.id));
    expect(await revisionOf(db, shop.id, trip.id)).toBe(before);
    await replaceTripDives(db, shop.id, trip.id, plan(second.id));
    expect(await revisionOf(db, shop.id, trip.id)).toBe(before + 1);
  });

  it("leaves a departure's dives alone when asked as another shop", async () => {
    const { db, shop, trip } = await departure();
    const [first, second] = await listDiveSites(db, shop.id);
    if (!first || !second) throw new Error("seeded shop needs two dive sites");
    const plan = (siteId: string) => normalizedDiveDrafts(1, [{ diveSiteId: siteId }]);
    await replaceTripDives(db, shop.id, trip.id, plan(first.id));
    const before = await revisionOf(db, shop.id, trip.id);
    const elsewhere = await otherShop(db);
    await replaceTripDives(db, elsewhere.shop.id, trip.id, plan(second.id));
    expect(await revisionOf(db, shop.id, trip.id)).toBe(before);
    const dives = await db.select().from(tripDives).where(eq(tripDives.tripId, trip.id));
    expect(dives.map((dive) => dive.diveSiteId)).toEqual([first.id]);
  });
});
