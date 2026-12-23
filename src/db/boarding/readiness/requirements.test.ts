import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { shops, tripRequirements, trips } from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";
import {
  getTripRequirements,
  getTripSiteRequirement,
  tripRequirementSummaries,
  tripRequirementsFor,
  upsertTripRequirements,
} from "./requirements";

const ctx = fileScopedShopContext();

describe("tripRequirementsFor", () => {
  it("answers for many departures what the single readers answer for each, and nothing for another shop", async () => {
    const { db, shop } = ctx;
    const rows = await db.select({ id: trips.id }).from(trips).where(eq(trips.shopId, shop.id));
    const tripIds = rows.map((row) => row.id);
    const [strict] = tripIds;
    if (!strict) throw new Error("no seeded departure");
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: strict,
      requiresWaiver: true,
      minimumCertificationLevel: "rescue",
      requiredSpecialties: [],
      requiresNitrox: true,
      requiresPayment: false,
    });

    const together = await tripRequirementsFor(db, shop.id, tripIds);
    expect(together.own.size).toBeGreaterThan(0);
    expect(together.site.size).toBeGreaterThan(0);
    for (const tripId of tripIds) {
      expect(together.own.get(tripId) ?? null).toEqual(
        await getTripRequirements(db, shop.id, tripId),
      );
      const siteGate = await getTripSiteRequirement(db, shop.id, tripId);
      expect(together.site.get(tripId) ?? null).toEqual(siteGate);
      expect(together.site.has(tripId)).toBe(siteGate !== null);
    }

    const [other] = await db
      .insert(shops)
      .values({ name: "Other Reef", slug: "other-reef-requirements", timezone: "UTC" })
      .returning();
    if (!other) throw new Error("other shop insert failed");
    const theirs = await tripRequirementsFor(db, other.id, tripIds);
    expect([theirs.own.size, theirs.site.size]).toEqual([0, 0]);
  });
});

describe("tripRequirementSummaries", () => {
  it("shows a departure's site gate when the departure sets none of its own", async () => {
    const { db, shop } = ctx;
    const rows = await db.select({ id: trips.id }).from(trips).where(eq(trips.shopId, shop.id));
    const tripIds = rows.map((row) => row.id);
    const { site } = await tripRequirementsFor(db, shop.id, tripIds);
    await db.delete(tripRequirements).where(eq(tripRequirements.shopId, shop.id));

    expect(site.size).toBeGreaterThan(0);
    expect(await tripRequirementSummaries(db, shop.id, tripIds)).toEqual(site);
  });
});
