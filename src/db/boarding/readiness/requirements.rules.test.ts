import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { type diveSites, tripDives, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { insertDiveSite, insertShop, insertTrip } from "@/test/rows";
import {
  getTripMaxDepthMeters,
  getTripRequirements,
  getTripSiteRequirement,
  tripRequirementSummaries,
  upsertTripRequirements,
} from "./requirements";

const ctx = fileScopedShopContext();

async function scene() {
  const { db } = ctx;
  const shop = await insertShop(db);
  const trip = await insertTrip(db, shop.id);
  const visit = async (tripId: string, over: Partial<typeof diveSites.$inferInsert>[]) => {
    for (const [index, columns] of over.entries()) {
      const site = await insertDiveSite(db, {
        shopId: shop.id,
        name: `Site ${tripId} ${index}`,
        ...columns,
      });
      await db
        .insert(tripDives)
        .values({ shopId: shop.id, tripId, diveNumber: index + 1, diveSiteId: site.id });
    }
  };
  const nothing = {
    shopId: shop.id,
    tripId: trip.id,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  };
  const save = (over: Partial<Parameters<typeof upsertTripRequirements>[1]> = {}) =>
    upsertTripRequirements(db, { ...nothing, ...over });
  return { db, shop, trip, visit, save };
}

describe("what a trip asks of a diver", () => {
  it("saves every answer, and replaces every answer on the next save", async () => {
    const { db, shop, trip, save } = await scene();
    const strict = {
      requiresWaiver: true,
      minimumCertificationLevel: "rescue",
      requiredSpecialties: ["deep", "wreck"],
      requiresNitrox: true,
      requiresPayment: true,
    } as const;
    const asked = { ...strict, requiredSpecialties: [...strict.requiredSpecialties] };
    const stored = () => getTripRequirements(db, shop.id, trip.id);
    expect(await stored()).toBeNull();
    expect(await save(asked)).toMatchObject({ ...asked, minimumCertificationIsDefault: false });
    expect(await stored()).toMatchObject(asked);
    await save();
    expect(await stored()).toMatchObject({
      requiresWaiver: false,
      minimumCertificationLevel: null,
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    await save(asked);
    expect(await stored()).toMatchObject(asked);
  });

  it("changes nothing on a deleted trip, a called-off one or another shop's", async () => {
    const { db, shop, trip, save } = await scene();
    const other = await insertShop(db);
    const at = (columns: Partial<typeof tripsWithDeleted.$inferInsert>) =>
      db.update(tripsWithDeleted).set(columns).where(eq(tripsWithDeleted.id, trip.id));
    expect(await save({ shopId: other.id, requiresNitrox: true })).toBeNull();
    await at({ deletedAt: nowDate() });
    expect(await save({ requiresNitrox: true })).toBeNull();
    await at({ deletedAt: null, ...calledOffColumns() });
    expect(await save({ requiresNitrox: true })).toBeNull();
    expect(await getTripRequirements(db, shop.id, trip.id)).toBeNull();
  });
});

describe("what a trip's dive sites ask", () => {
  it("counts every dive's site, not only the first, and reads the deepest", async () => {
    const { db, shop, trip, visit } = await scene();
    const other = await insertShop(db);
    expect(await getTripSiteRequirement(db, shop.id, trip.id)).toBeNull();
    expect(await getTripMaxDepthMeters(db, shop.id, trip.id)).toBeNull();
    await visit(trip.id, [
      { maxDepthMeters: 12 },
      {
        maxDepthMeters: 38,
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: ["deep"],
        requiresNitrox: true,
      },
      { maxDepthMeters: null },
    ]);
    expect(await getTripSiteRequirement(db, shop.id, trip.id)).toMatchObject({
      minimumCertificationLevel: "advanced_open_water",
      requiredSpecialties: ["deep"],
      requiresNitrox: true,
    });
    expect(await getTripMaxDepthMeters(db, shop.id, trip.id)).toBe(38);
    expect(await getTripSiteRequirement(db, other.id, trip.id)).toBeNull();
    expect(await getTripMaxDepthMeters(db, other.id, trip.id)).toBeNull();
  });

  it("lists only the trips that ask something, the trip's own rule joined with its sites'", async () => {
    const { db, shop, trip, visit, save } = await scene();
    const easy = await insertTrip(db, shop.id);
    const bare = await insertTrip(db, shop.id);
    await visit(easy.id, [{ maxDepthMeters: 10 }]);
    await visit(trip.id, [{ requiresNitrox: true, requiredSpecialties: ["wreck"] }]);
    await save({ minimumCertificationLevel: "rescue", requiredSpecialties: ["deep"] });
    await save({ tripId: bare.id });
    const listed = await tripRequirementSummaries(db, shop.id, [trip.id, easy.id, bare.id]);
    expect([...listed.keys()]).toEqual([trip.id]);
    const asked = listed.get(trip.id);
    expect(asked).toMatchObject({ minimumCertificationLevel: "rescue", requiresNitrox: true });
    expect(asked?.requiredSpecialties.toSorted()).toEqual(["deep", "wreck"]);
  });
});
