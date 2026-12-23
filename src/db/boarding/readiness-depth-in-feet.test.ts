import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getTripManifests } from "@/db/boarding/manifests";
import { diveSites, shops } from "@/db/schema";
import { nextOfflineManifestSnapshotRevision } from "@/features/boarding/offline-manifest-snapshots/store";
import { depthToMeters } from "@/lib/sites/depth-units";
import { fileScopedShopContext } from "@/test/db";
import { readinessFixturesFor } from "@/test/substrate-fixtures/db/readiness-test-fixtures";
import { getBookingReadiness, getTripMaxDepthMeters, listTripReadiness } from "./readiness";

const ctx = fileScopedShopContext();
const { withSecondSiteRequirement } = readinessFixturesFor(ctx);

/** A Florida shop types 60 ft; the column keeps 18.288 m, "a float so 60 ft reads back as 60". */
async function sixtyFootReef() {
  const { db, shop, reef, rosterEntry } = await withSecondSiteRequirement({});
  await db.update(shops).set({ depthUnit: "feet" }).where(eq(shops.id, shop.id));
  await db
    .update(diveSites)
    .set({ depthMinMeters: null, maxDepthMeters: depthToMeters(60, "feet") })
    .where(eq(diveSites.shopId, shop.id));
  return { db, shop, reef, rosterEntry };
}

describe("a departure to a site whose depth was typed in feet", () => {
  it("reads its deepest site", async () => {
    const { db, shop, reef } = await sixtyFootReef();
    expect(await getTripMaxDepthMeters(db, shop.id, reef.id)).toBeCloseTo(18.288, 6);
  });

  it("answers the boarding gate for one seat", async () => {
    const { db, shop, rosterEntry } = await sixtyFootReef();
    expect(await getBookingReadiness(db, shop.id, rosterEntry.booking.id)).not.toBeNull();
  });

  it("lists the roster's readiness", async () => {
    const { db, shop, reef } = await sixtyFootReef();
    expect((await listTripReadiness(db, shop.id, reef.id)).length).toBeGreaterThan(0);
  });

  it("builds the manifest the crew count from", async () => {
    const { db, shop, reef } = await sixtyFootReef();
    expect(await nextOfflineManifestSnapshotRevision(db, shop.id, reef.id)).not.toBeNull();
    const manifests = await getTripManifests(db, shop.id, reef.id);
    expect(manifests?.[0]?.divers.length).toBeGreaterThan(0);
  });
});
