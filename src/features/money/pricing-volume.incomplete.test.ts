import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkoutsOfEitherPurpose,
  pricingVolumeStatements,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { unseededTestDb } from "@/test/db";
import { closePricingMonth, hasIncompleteCollectionEvidence } from "./pricing-volume";

const JUNE = { year: 2031, month: 6 };
const ZONE = "America/New_York";
const TERMS = { plan: "percent_of_volume", monthlyCents: 0, basisPoints: 300 } as const;
const COMPLETED = new Date("2031-06-25T12:00:00Z");
afterEach(() => vi.unstubAllEnvs());

type Checkout = Partial<typeof checkoutsOfEitherPurpose.$inferInsert>;

async function fixture() {
  const db = await unseededTestDb();
  const [shop] = await db
    .insert(shops)
    .values({ name: "Hold Shop", slug: "hold-shop", timezone: ZONE })
    .returning();
  const [trip] = shop
    ? await db
        .insert(tripsWithDeleted)
        .values({
          shopId: shop.id,
          title: "Reef",
          startsAt: new Date("2031-09-01T12:00:00Z"),
          endsAt: new Date("2031-09-01T15:00:00Z"),
          capacity: 8,
        })
        .returning()
    : [];
  if (!shop || !trip) throw new Error("fixture missing");
  let n = 0;
  const checkout = (values: Checkout) => {
    n += 1;
    return db.insert(checkoutsOfEitherPurpose).values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: shop.id,
      tripId: trip.id,
      currency: "usd",
      stripeAccountId: "acct_hold",
      stripeSessionId: `cs_hold_${n}`,
      totalCents: 10_000,
      amountPerDiverCents: 10_000,
      status: "completed",
      completedAt: COMPLETED,
      settledTotalCents: 10_000,
      taxCents: 0,
      ...values,
    });
  };
  const held = (freeUntil: Date | null = null) =>
    hasIncompleteCollectionEvidence(db, shop.id, "usd", freeUntil);
  const close = (freeUntil: Date | null = null) => {
    vi.stubEnv("DIVEDAY_CLOCK", "2031-10-02T12:00:00Z");
    return closePricingMonth(db, {
      shopId: shop.id,
      month: JUNE,
      timeZone: ZONE,
      terms: TERMS,
      freeUntil,
      currency: "usd",
    });
  };
  return { db, checkout, held, close };
}

describe("a receipt whose evidence is incomplete is held, and the month still closes", () => {
  it("holds a completed checkout with no settled total, when the shop never had free time", async () => {
    const f = await fixture();
    const [unsettled] = await f.checkout({ settledTotalCents: null }).returning();
    expect(await f.held()).toBe(true);
    await expect(f.close()).resolves.toMatchObject({
      volumeCents: 0,
      heldCheckouts: [unsettled?.id],
    });
  });

  it("does not hold one completed before free time ended", async () => {
    const f = await fixture();
    await f.checkout({ settledTotalCents: null });
    expect(await f.held(new Date("2031-06-26T00:00:00Z"))).toBe(false);
    expect(await f.held(new Date("2031-06-25T00:00:00Z"))).toBe(true);
  });

  it("holds a receipt paid after the books closed, however long ago free time ended", async () => {
    const f = await fixture();
    const [late] = await f
      .checkout({
        status: "expired",
        completedAt: null,
        paidAfterCloseAt: COMPLETED,
        paidAfterCloseCents: 10_000,
        collectionNeedsReview: true,
      })
      .returning();
    expect(await f.held()).toBe(true);
    expect(await f.held(new Date("2031-06-26T00:00:00Z"))).toBe(false);
    await expect(f.close(new Date("2031-06-26T00:00:00Z"))).resolves.toMatchObject({
      volumeCents: 0,
      heldCheckouts: [],
    });
    await f.db.delete(pricingVolumeStatements);
    await expect(f.close()).resolves.toMatchObject({ volumeCents: 0, heldCheckouts: [late?.id] });
  });

  it("holds a receipt flagged for review even when its totals are settled", async () => {
    const f = await fixture();
    expect(await f.held()).toBe(false);
    await f.checkout({ collectionNeedsReview: true });
    expect(await f.held()).toBe(true);
  });

  it("holds a taxed checkout with no tax recorded, and only a taxed one", async () => {
    const f = await fixture();
    await f.checkout({ taxEnabled: false, taxCents: null });
    expect(await f.held()).toBe(false);
    await f.checkout({ taxEnabled: true, taxCents: null });
    expect(await f.held()).toBe(true);
    await f.db
      .update(checkoutsOfEitherPurpose)
      .set({ taxCents: 0 })
      .where(and(eq(checkoutsOfEitherPurpose.taxEnabled, true)));
    expect(await f.held()).toBe(false);
  });
});
