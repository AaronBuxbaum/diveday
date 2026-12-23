// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_DB as db } from "@/test/sentinel-db";

const account = vi.hoisted((): { row: unknown; origin: string; requiresPayment: boolean } => ({
  row: null,
  requiresPayment: false,
  origin: "https://diveday.test",
}));

vi.mock("@/db/money/stripe-accounts", () => ({
  getShopStripeAccount: vi.fn(async () => account.row),
  canAcceptPayments: (row: { chargesEnabled?: boolean } | null) => Boolean(row?.chargesEnabled),
}));
vi.mock("@/db/boarding/readiness", () => ({
  getTripRequirements: vi.fn(async () => ({ requiresPayment: account.requiresPayment })),
}));
vi.mock("@/lib/messages/notifications", () => ({ publicAppUrl: () => account.origin }));

const { getShopStripeAccount } = await import("@/db/money/stripe-accounts");
const { payAtBookingFor } = await import("./pay-at-booking");

const SHOP = { id: "shop-1", passThroughFee: null };
const PRICED = { id: "trip-1", priceCents: 12_000, course: null };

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
      (
        await payAtBookingFor(db, {
          shop: SHOP,
          trip: { id: "trip-1", priceCents: null, course: null },
        })
      ).payAtBooking,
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
          trip: { id: "trip-1", priceCents: 0, course: null },
        })
      ).payAtBooking,
    ).toBe(true);
  });

  describe("on the demo's test-mode account", () => {
    beforeEach(() => {
      vi.stubEnv("STRIPE_DEMO_ACCOUNT_ID", "acct_demo123456");
      vi.stubEnv("STRIPE_DEMO_SECRET_KEY", "sk_test_demo12345678");
      account.row = { chargesEnabled: true, stripeAccountId: "acct_demo123456" };
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([true, false])(
      "asks for a card only when the trip requires payment: %s",
      async (on) => {
        account.requiresPayment = on;
        expect((await payAtBookingFor(db, { shop: SHOP, trip: PRICED })).payAtBooking).toBe(on);
      },
    );

    it("leaves a real shop's trip that does not require payment paying at booking", async () => {
      account.requiresPayment = false;
      account.row = { chargesEnabled: true, stripeAccountId: "acct_real1234567" };
      expect((await payAtBookingFor(db, { shop: SHOP, trip: PRICED })).payAtBooking).toBe(true);
    });
  });
});
