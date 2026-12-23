import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { shops, trips } from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";
import {
  getTripRequirements,
  getTripSiteRequirement,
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
      expect(together.site.get(tripId) ?? null).toEqual(
        await getTripSiteRequirement(db, shop.id, tripId),
      );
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
