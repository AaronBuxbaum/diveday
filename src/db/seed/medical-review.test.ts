import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, peopleWithRemoved, tripsWithDeleted, waiverRecords } from "@/db/schema";
import { nowMs } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { createDemoShop } from ".";
import { HELD_DIVER_WAIVER_IDS, seedMedicalReview } from "./medical-review";

// The scenario's fixture names, as seedMedicalReview writes them.
const DEMO_MEDICAL_REVIEW_DIVER = "Morgan Vale";
const DEMO_MEDICAL_REVIEW_TRIP = "Afternoon Two-Tank — French Reef";

import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";

describe("seeded medical-review training scenario", () => {
  it("blocks one synthetic, future-trip diver without storing medical answers", async () => {
    const { db, shop } = await seededShopContext();
    const [fixture] = await db
      .select({
        personName: peopleWithRemoved.fullName,
        tripTitle: tripsWithDeleted.title,
        startsAt: tripsWithDeleted.startsAt,
        status: waiverRecords.status,
        medicalReviewRequired: waiverRecords.medicalReviewRequired,
        medicalAnswers: waiverRecords.medicalAnswers,
      })
      .from(waiverRecords)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, waiverRecords.personId))
      .innerJoin(bookings, eq(bookings.id, waiverRecords.bookingId))
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(waiverRecords.shopId, shop.id),
          eq(peopleWithRemoved.fullName, DEMO_MEDICAL_REVIEW_DIVER),
        ),
      );

    expect(fixture).toMatchObject({
      personName: DEMO_MEDICAL_REVIEW_DIVER,
      tripTitle: DEMO_MEDICAL_REVIEW_TRIP,
      status: "medical_review",
      medicalReviewRequired: true,
      medicalAnswers: null,
    });
    expect(fixture?.startsAt.getTime()).toBeGreaterThan(nowMs());
  });

  it("repairs a partial scenario without duplicating its person or booking", async () => {
    const { db, shop } = await seededShopContext();
    const template = await getCurrentWaiverTemplate(db, shop.id);
    const tripRows = await db
      .select()
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id));
    if (!template) throw new Error("test fixture waiver template missing");

    const [fixturePerson] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.fullName, DEMO_MEDICAL_REVIEW_DIVER),
        ),
      );
    if (!fixturePerson) throw new Error("test fixture medical-review diver missing");
    await db
      .delete(waiverRecords)
      .where(and(eq(waiverRecords.shopId, shop.id), eq(waiverRecords.personId, fixturePerson.id)));

    // Re-running the scenario names the same reviewer it would have the first
    // time; who that is does not matter to this test, only that it is a real
    // staff row the foreign key accepts. `canonical: true` because this *is*
    // blue-mantis, which is what the real seed passes for it — and what makes
    // the re-inserted row take its pinned id back.
    await seedMedicalReview(db, {
      shopId: shop.id,
      waiverTemplate: template,
      tripRows,
      reviewerId: fixturePerson.id,
      canonical: true,
    });

    const peopleRows = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.fullName, DEMO_MEDICAL_REVIEW_DIVER),
        ),
      );
    const bookingRows = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.personId, fixturePerson.id)));
    const waiverRows = await db
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(and(eq(waiverRecords.shopId, shop.id), eq(waiverRecords.personId, fixturePerson.id)));
    expect(peopleRows).toHaveLength(1);
    expect(bookingRows).toHaveLength(1);
    expect(waiverRows).toHaveLength(1);
  });
});

/**
 * The flake this scenario caused, pinned so it cannot come back.
 *
 * Both held divers sign at `at(-1, 10)` — the same instant, deliberately. The
 * signature log orders by `signedAt` then `id`, so with `defaultRandom()` ids
 * the two rows swapped on every re-seed, and `staff-waivers`,
 * `staff-waivers-record` and `waiver-materiality-choice` reported 8 changed
 * captures on pull requests that touched no rendering code. Nothing
 * failed: a visual difference never fails the build, so this cost a reviewer's
 * attention on every unrelated branch instead.
 *
 * The first assertion is the fix; the second is what makes it necessary, and
 * will start failing if somebody gives these divers distinct times — at which
 * point the pinned ids are no longer load-bearing and this test should say so
 * rather than be deleted quietly.
 */
describe("the held divers' waiver rows sort deterministically", () => {
  it("pins an id on every record that ties with another on signedAt", async () => {
    const { db, shop } = await seededShopContext();
    const rows = await db
      .select({ id: waiverRecords.id, signedAt: waiverRecords.signedAt })
      .from(waiverRecords)
      .where(eq(waiverRecords.shopId, shop.id));

    const byInstant = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.signedAt) continue;
      const key = row.signedAt.toISOString();
      byInstant.set(key, [...(byInstant.get(key) ?? []), row.id]);
    }

    // Every group of records sharing one instant is ordered by id alone, so
    // every id in it has to be one the seed chose rather than one Postgres did.
    const pinned = new Set<string>(Object.values(HELD_DIVER_WAIVER_IDS));
    for (const [instant, ids] of byInstant) {
      if (ids.length < 2) continue;
      for (const id of ids) {
        expect(
          pinned.has(id),
          `waiver record ${id} ties with ${ids.length - 1} other(s) at ${instant} but carries a random id, so the signature log's order flips on every re-seed`,
        ).toBe(true);
      }
    }
  });

  /**
   * The bug the first version of this fix shipped.
   *
   * A literal primary key can exist once per database, and this seeder runs for
   * every shop — the per-visitor demo shops of ADR 20260724-per-visitor-demo-shops
   * and the `privateShop` a spec takes when it writes shop-wide settings
   * (ADR 20260815-per-test-private-shops). Pinning unconditionally made the
   * *second* shop in a database fail on a duplicate key, which is a broken demo
   * signup and a broken e2e fixture, not a flaky picture.
   *
   * So the pin is gated on the canonical shop, and this is the assertion that
   * the gate exists: a second shop seeds without conflict, and its own rows are
   * database-assigned.
   */
  it("does not reuse those ids on a second shop in the same database", async () => {
    const { db, shop } = await seededShopContext();
    const second = await createDemoShop(db);
    expect(second.slug).not.toBe(shop.slug);

    const pinned = Object.values(HELD_DIVER_WAIVER_IDS);
    const rows = await db
      .select({ id: waiverRecords.id, shopId: waiverRecords.shopId })
      .from(waiverRecords)
      .where(inArray(waiverRecords.id, pinned));

    // Both pinned ids exist exactly once, and both belong to blue-mantis. The
    // second shop's held divers are there too, under ids Postgres chose.
    expect(rows).toHaveLength(pinned.length);
    for (const row of rows) expect(row.shopId).toBe(shop.id);
  });

  it("still seeds the two held divers at the same instant", async () => {
    const { db, shop } = await seededShopContext();
    const held = await db
      .select({ signedAt: waiverRecords.signedAt })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.shopId, shop.id),
          inArray(waiverRecords.id, Object.values(HELD_DIVER_WAIVER_IDS)),
        ),
      );
    expect(held).toHaveLength(2);
    expect(held[0]?.signedAt?.toISOString()).toBe(held[1]?.signedAt?.toISOString());
  });
});
