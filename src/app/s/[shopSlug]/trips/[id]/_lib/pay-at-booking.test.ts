// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const account = vi.hoisted(() => ({ row: null as unknown, origin: "https://diveday.test" }));

vi.mock("@/db/money/stripe-accounts", () => ({
  getShopStripeAccount: vi.fn(async () => account.row),
  canAcceptPayments: (row: { chargesEnabled?: boolean } | null) => Boolean(row?.chargesEnabled),
}));
vi.mock("@/lib/messages/notifications", () => ({ publicAppUrl: () => account.origin }));

const { getShopStripeAccount } = await import("@/db/money/stripe-accounts");
const { payAtBookingFor } = await import("./pay-at-booking");

const SHOP = { id: "shop-1", passThroughFee: null };
const PRICED = { priceCents: 12_000, course: null };
const db = {} as never;

beforeEach(() => {
  account.row = { chargesEnabled: true };
  account.origin = "https://diveday.test";
  vi.mocked(getShopStripeAccount).mockClear();
});

describe("payAtBookingFor", () => {
  it("pays at booking for a priced trip on a shop that can take a card", async () => {
    expect(await payAtBookingFor(db, { shop: SHOP, trip: PRICED })).toMatchObject({
      payAtBooking: true,
    });
  });

  it("pays at the shop when the account cannot charge, or there is no origin", async () => {
    account.row = { chargesEnabled: false };
    expect((await payAtBookingFor(db, { shop: SHOP, trip: PRICED })).payAtBooking).toBe(false);
    account.row = { chargesEnabled: true };
    account.origin = "";
    expect((await payAtBookingFor(db, { shop: SHOP, trip: PRICED })).payAtBooking).toBe(false);
  });

  it("never reads the account for an unpriced trip or no trip", async () => {
    expect(
      (await payAtBookingFor(db, { shop: SHOP, trip: { priceCents: null, course: null } }))
        .payAtBooking,
    ).toBe(false);
    expect((await payAtBookingFor(db, { shop: SHOP, trip: null })).payAtBooking).toBe(false);
    expect(getShopStripeAccount).not.toHaveBeenCalled();
  });

  it("counts a pass-through fee toward a price", async () => {
    const fee = { name: "Reef tax", amountCents: 500 };
    expect(
      (
        await payAtBookingFor(db, {
          shop: { id: "shop-1", passThroughFee: fee },
          trip: { priceCents: 0, course: null },
        })
      ).payAtBooking,
    ).toBe(true);
  });

  // The page and the action must ask the one rule, never a copy of it.
  it("is the rule both the trip page and the booking action ask", () => {
    for (const file of ["page-reads.ts", "../actions.ts"]) {
      const source = readFileSync(join(import.meta.dirname, file), "utf8");
      expect(source).toContain("payAtBookingFor(");
      expect(source).not.toMatch(/canAcceptPayments\(/);
    }
  });
});
