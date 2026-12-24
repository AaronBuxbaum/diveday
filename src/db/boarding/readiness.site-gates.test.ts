import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cards, diveSites, shops, tripsWithDeleted } from "@/db/schema";
import { getTripRoster, listTripDives } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";
import { readinessFixturesFor } from "@/test/substrate-fixtures/db/readiness-test-fixtures";
import {
  createCard,
  getBookingReadiness,
  listTripReadiness,
  listTripsReadiness,
  reviewCard,
  tripRequirementSummaries,
  upsertTripRequirements,
} from "./readiness";

const ctx = fileScopedShopContext();

const { readinessContext, withSecondSiteRequirement, verifiedOpenWaterCard } =
  readinessFixturesFor(ctx);

describe("depth advisory (H-20260724-certification-levels-agency-rules — a warning, never a gate)", () => {
  /**
   * The seeded two-tank trip visits more than one site, so these helpers set
   * every site the shop owns — otherwise a sibling site's depth leaks into the
   * result and the assertion is about the wrong number.
   */
  async function withAllSiteDepths(meters: number | null) {
    const { db, shop, reef, rosterEntry } = await readinessContext();
    await db
      .update(diveSites)
      .set({ maxDepthMeters: meters, depthMinMeters: null })
      .where(eq(diveSites.shopId, shop.id));
    // These cases are written in metres; the Key Largo demo reads feet.
    await db.update(shops).set({ depthUnit: "meters" }).where(eq(shops.id, shop.id));
    // A verified Open Water card, so there is a ceiling (18 m) to measure at all.
    const card = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      level: "open_water",
      identifier: "PADI-DEPTH-OW",
    });
    if (!card) throw new Error("expected certification to insert");
    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
    });
    const rows = await listTripReadiness(db, shop.id, reef.id);
    const diver = rows.find((row) => row.booking.id === rosterEntry.booking.id);
    if (!diver) throw new Error("demo booking missing from readiness");
    return { db, shop, reef, rosterEntry, diver };
  }

  it("warns when the trip goes deeper than the card trains for", async () => {
    const { diver } = await withAllSiteDepths(30);
    const [advisory] = diver.advisories;
    expect(advisory).toMatchObject({ code: "depth_exceeds_ceiling", params: { siteDepth: 30 } });
    expect(advisory?.params).toMatchObject({ limitDepth: 18, basis: "certification" });
  });

  it("never turns that warning into a blocker — the diver still boards", async () => {
    // An instructor may keep this diver shallower on purpose (more: readiness-advisories.test.ts).
    const { diver } = await withAllSiteDepths(30);
    expect(diver.advisories.map((advisory) => advisory.code)).toEqual(["depth_exceeds_ceiling"]);
    expect(diver.readiness.blockers.some((blocker) => blocker.code.includes("depth"))).toBe(false);
  });

  it("takes the deepest site the trip visits, not just the first", async () => {
    // The two-tank case the naive version gets wrong: dive one is shallow and
    // dive two is the deep one, so reading only the primary site goes quiet on
    // exactly the trip that needed the warning.
    const { db, shop, reef, rosterEntry } = await withAllSiteDepths(10);
    const dives = await listTripDives(db, shop.id, reef.id);
    const deeper = dives
      .map(({ dive }) => dive.diveSiteId)
      .find((id) => id && id !== reef.diveSite?.id);
    if (!deeper) throw new Error("seeded two-tank trip should visit a second site");
    await db
      .update(diveSites)
      .set({ maxDepthMeters: 35 })
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.id, deeper)));

    const rows = await listTripReadiness(db, shop.id, reef.id);
    const diver = rows.find((row) => row.booking.id === rosterEntry.booking.id);
    expect(diver?.advisories).toMatchObject([
      { code: "depth_exceeds_ceiling", params: { siteDepth: 35 } },
    ]);
  });
});

describe("site cert gate across the whole itinerary (DOM-C1)", () => {
  it("blocks an Open Water diver when dive two's site needs Advanced, not just dive one's", async () => {
    const { db, shop, reef, rosterEntry } = await withSecondSiteRequirement({
      minimumCertificationLevel: "advanced_open_water",
    });
    await verifiedOpenWaterCard(db, shop.id, rosterEntry.person.id);

    const readiness = await getBookingReadiness(db, shop.id, rosterEntry.booking.id);
    expect(readiness?.blockers).toContainEqual(
      expect.objectContaining({ code: "certification_insufficient" }),
    );
    // And the batch path agrees — it built its own primary-only query.
    const [batch] = (await listTripsReadiness(db, shop.id, [reef.id])).filter(
      (row) => row.booking.id === rosterEntry.booking.id,
    );
    expect(batch?.readiness.blockers).toContainEqual(
      expect.objectContaining({ code: "certification_insufficient" }),
    );
  });

  it("demands a specialty that only dive two's site asks for", async () => {
    const { db, shop, reef, rosterEntry } = await withSecondSiteRequirement({
      requiredSpecialties: ["deep"],
    });

    expect(
      (await getBookingReadiness(db, shop.id, rosterEntry.booking.id))?.blockers,
    ).toContainEqual(expect.objectContaining({ code: "specialty_missing" }));
    const [batch] = (await listTripsReadiness(db, shop.id, [reef.id])).filter(
      (row) => row.booking.id === rosterEntry.booking.id,
    );
    expect(batch?.readiness.blockers).toContainEqual(
      expect.objectContaining({ code: "specialty_missing" }),
    );
  });

  it("demands nitrox when only dive two's site runs on it", async () => {
    const { db, shop, reef } = await withSecondSiteRequirement({ requiresNitrox: true });
    // A booked diver with no nitrox card on file, so the blocker is unambiguous.
    const roster = await getTripRoster(db, shop.id, reef.id);
    const nitroxHolders = new Set(
      (
        await db
          .select({ personId: cards.personId })
          .from(cards)
          .where(and(eq(cards.kind, "nitrox"), eq(cards.shopId, shop.id), isNull(cards.deletedAt)))
      ).map((r) => r.personId),
    );
    const entry = roster.find((r) => !nitroxHolders.has(r.person.id));
    if (!entry) throw new Error("expected a booked diver without a nitrox card");

    expect((await getBookingReadiness(db, shop.id, entry.booking.id))?.blockers).toContainEqual(
      expect.objectContaining({ code: "nitrox_missing" }),
    );
    const [batch] = (await listTripsReadiness(db, shop.id, [reef.id])).filter(
      (row) => row.booking.id === entry.booking.id,
    );
    expect(batch?.readiness.blockers).toContainEqual(
      expect.objectContaining({ code: "nitrox_missing" }),
    );
  });

  it("unions the sites rather than letting one of them win", async () => {
    // The batch path built its map with `new Map(rows.map(...))`, which is
    // last-write-wins per trip: with a requirement on each site, whichever row
    // arrived last silently erased the other.
    const { db, shop, reef, rosterEntry } = await withSecondSiteRequirement({
      requiredSpecialties: ["deep"],
    });
    if (!reef.diveSite?.id) throw new Error("seeded two-tank trip should have a primary site");
    await db
      .update(diveSites)
      .set({ requiredSpecialties: ["wreck"] })
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.id, reef.diveSite?.id)));

    const expected = [
      expect.objectContaining({ code: "specialty_missing", params: { specialty: "deep" } }),
      expect.objectContaining({ code: "specialty_missing", params: { specialty: "wreck" } }),
    ];
    const readiness = await getBookingReadiness(db, shop.id, rosterEntry.booking.id);
    expect(readiness?.blockers).toEqual(expect.arrayContaining(expected));
    const [batch] = (await listTripsReadiness(db, shop.id, [reef.id])).filter(
      (row) => row.booking.id === rosterEntry.booking.id,
    );
    expect(batch?.readiness.blockers).toEqual(expect.arrayContaining(expected));
  });

  it("stops reading a deleted departure's site requirement", async () => {
    const { db, shop, reef, rosterEntry } = await withSecondSiteRequirement({
      minimumCertificationLevel: "advanced_open_water",
    });
    // Present first, so the assertion below is about the delete and not about
    // the requirement having never been readable.
    const before = (await listTripsReadiness(db, shop.id, [reef.id])).filter(
      (row) => row.booking.id === rosterEntry.booking.id,
    );
    expect(before[0]?.siteRequirement).toMatchObject({
      minimumCertificationLevel: "advanced_open_water",
    });

    // Deleting a departure stamps the column and leaves the row and all five of
    // its children in place (ADR 20260820-every-delete-is-soft), which is what
    // makes a forgotten filter render it.
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(and(eq(tripsWithDeleted.shopId, shop.id), eq(tripsWithDeleted.id, reef.id)));

    for (const row of await listTripsReadiness(db, shop.id, [reef.id])) {
      expect(row.siteRequirement).toBeNull();
    }
  });

  it("still reads a requirement on the primary site when no other site has one", async () => {
    const { db, shop, reef, rosterEntry } = await withSecondSiteRequirement({});
    if (!reef.diveSite?.id) throw new Error("seeded two-tank trip should have a primary site");
    await db
      .update(diveSites)
      .set({ minimumCertificationLevel: "rescue" })
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.id, reef.diveSite?.id)));
    await verifiedOpenWaterCard(db, shop.id, rosterEntry.person.id);

    expect(
      (await getBookingReadiness(db, shop.id, rosterEntry.booking.id))?.blockers,
    ).toContainEqual(expect.objectContaining({ code: "certification_insufficient" }));
  });
});

/**
 * The public schedule's own read. Asserted against the demo shop
 * rather than a hand-built fixture on purpose: these three departures are the
 * ones whose *descriptions* used to carry the requirement in prose, so this is
 * also the proof that deleting those sentences lost nothing.
 */
describe("tripRequirementSummaries — the gate every card on a page shows", () => {
  async function scheduleContext() {
    const { db, shop } = ctx;
    const upcoming = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const find = (prefix: string) => {
      const trip = upcoming.find((entry) => entry.title.startsWith(prefix));
      if (!trip) throw new Error(`demo trip missing: ${prefix}`);
      return trip;
    };
    const summaries = await tripRequirementSummaries(
      db,
      shop.id,
      upcoming.map((trip) => trip.id),
    );
    return { db, shop, find, summaries };
  }

  it("folds a site's gate into the trip's own, taking the stricter level", async () => {
    const { find, summaries } = await scheduleContext();
    // The wreck charter asks only for Open Water itself; Spiegel Grove is what
    // demands Advanced Open Water and a Deep card, and the trip adds nitrox.
    // Reading the trip row alone would under-report all three.
    expect(summaries.get(find("Wreck Trip — Spiegel Grove").id)).toEqual({
      minimumCertificationLevel: "advanced_open_water",
      requiredSpecialties: ["deep"],
      requiresNitrox: true,
    });
  });

  it("carries a trip-level specialty with no site behind it", async () => {
    const { find, summaries } = await scheduleContext();
    expect(summaries.get(find("Night Dive").id)).toEqual({
      minimumCertificationLevel: "open_water",
      requiredSpecialties: ["night"],
      requiresNitrox: false,
    });
  });

  it("still reports a plain level gate on an ordinary reef charter", async () => {
    const { find, summaries } = await scheduleContext();
    expect(summaries.get(find("Two-Tank Reef — Molasses").id)).toEqual({
      minimumCertificationLevel: "open_water",
      requiredSpecialties: [],
      requiresNitrox: false,
    });
  });

  it("omits a departure that demands nothing, so the card renders no line", async () => {
    const { db, shop, find, summaries } = await scheduleContext();
    const reef = find("Two-Tank Reef — Molasses");
    expect(summaries.has(reef.id)).toBe(true);

    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: true,
      minimumCertificationLevel: null,
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    // Molasses Reef itself demands nothing, so with the trip's own gate cleared
    // there is no requirement left anywhere on the itinerary.
    const after = await tripRequirementSummaries(db, shop.id, [reef.id]);
    expect(after.has(reef.id)).toBe(false);
  });

  it("answers with an empty map for no trips, without touching the database", async () => {
    const { db, shop } = ctx;
    expect(await tripRequirementSummaries(db, shop.id, [])).toEqual(new Map());
  });
});
