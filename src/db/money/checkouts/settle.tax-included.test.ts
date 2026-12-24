import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { attributableTotalCents, capturedTotalCents } from "@/db/money/checkout-shares";
import {
  markCheckoutPaidBySessionId,
  retirePendingCheckoutIfRepriced,
  startBookingCheckout,
} from "@/db/money/checkouts";
import {
  checkoutContextFor,
  REEF_PRICE_CENTS,
  startInput,
} from "@/db/money/checkouts.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { checkoutBookingsOfEitherPurpose, fareCheckouts, shops } from "@/db/schema";
import { setShopSwitches } from "@/db/shop-setup/shop-switches";
import { getShopById } from "@/db/shop-setup/shops";
import { shopPricesIncludeTax } from "@/lib/money/tax";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const ASKED = REEF_PRICE_CENTS * 2;
const VAT = 6_248;

let ctx: Awaited<ReturnType<typeof checkoutContext>>;

beforeEach(async () => {
  ctx = await checkoutContext();
  await ctx.db
    .update(shops)
    .set({ taxEnabled: true, addressCountry: "ES", pricesIncludeTax: null })
    .where(eq(shops.id, ctx.shop.id));
});

async function opened() {
  const seen = recordingCheckout();
  const outcome = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, ctx.bookingIds),
    seen.provider,
  );
  if (!outcome.ok) throw new Error(outcome.reason);
  return { request: seen.requests[0], checkout: outcome.checkout };
}

const paid = (sessionId: string, total: number, tax: number) =>
  markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: sessionId,
    settledTotalCents: total,
    settledTaxCents: tax,
  });

const seats = () =>
  Promise.all(ctx.bookingIds.map((id) => getBookingPayment(ctx.db, ctx.shop.id, id)));

it("asks Stripe for the listed price with the tax inside it, and records that it did", async () => {
  const { request, checkout } = await opened();
  expect(request).toMatchObject({ taxEnabled: true, taxInclusive: true });
  expect(checkout).toMatchObject({ taxEnabled: true, taxInclusive: true, totalCents: ASKED });
});

it("keeps the listed price as what each diver paid, with the tax on record", async () => {
  const { checkout } = await opened();
  const settled = await paid(checkout.stripeSessionId, ASKED, VAT);
  expect(settled).toMatchObject({
    settledTotalCents: ASKED,
    taxCents: VAT,
    collectionNeedsReview: false,
  });
  for (const seat of await seats()) {
    expect(seat).toMatchObject({ status: "paid", amountCents: REEF_PRICE_CENTS });
  }
});

it("does not let included tax excuse a charge above the listed price", async () => {
  const { checkout } = await opened();
  const settled = await paid(checkout.stripeSessionId, ASKED + VAT, VAT);
  expect(settled).toMatchObject({ settledTotalCents: ASKED, collectionNeedsReview: true });
});

describe("tax added on top", () => {
  beforeEach(() => setShopSwitches(ctx.db, ctx.shop.id, { pricesIncludeTax: false }));

  async function paidBeforeStripeGaveATotal() {
    const { checkout } = await opened();
    await markCheckoutPaidBySessionId(ctx.db, {
      stripeSessionId: checkout.stripeSessionId,
      settledTotalCents: null,
      settledTaxCents: VAT,
    });
    return checkout.stripeSessionId;
  }

  it("still widens the ceiling when a replay leaves the tax out", async () => {
    const sessionId = await paidBeforeStripeGaveATotal();
    expect(
      await markCheckoutPaidBySessionId(ctx.db, {
        stripeSessionId: sessionId,
        settledTotalCents: ASKED + VAT,
      }),
    ).toMatchObject({
      settledTotalCents: ASKED + VAT,
      taxCents: VAT,
      collectionNeedsReview: false,
    });
  });

  it("does not when the replay says there was none", async () => {
    const sessionId = await paidBeforeStripeGaveATotal();
    expect(await paid(sessionId, ASKED + VAT, 0)).toMatchObject({
      settledTotalCents: ASKED,
      collectionNeedsReview: true,
    });
  });
});

it.each([
  ["less tax than was paid", ASKED, VAT, false],
  ["a payment that was all tax", 500, 500, false],
  ["no tax at all", ASKED, null, false],
  ["tax on a payment of nothing", 0, 5, true],
  ["more tax than was asked, and no total", null, ASKED + 1, true],
])("logs %s only when Stripe's figures cannot both be right", async (_why, total, tax, logs) => {
  const { checkout } = await opened();
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: checkout.stripeSessionId,
    settledTotalCents: total,
    settledTaxCents: tax,
  });
  const lines = logged.mock.calls.map(([line]) => String(line));
  logged.mockRestore();
  expect(lines.some((line) => line.includes("checkout.tax_over_total"))).toBe(logs);
});

it("never counts included tax twice when Stripe gives no total", async () => {
  const { checkout } = await opened();
  const row = { ...checkout, settledTotalCents: null, taxCents: VAT };
  expect(capturedTotalCents(row)).toBe(attributableTotalCents(row));
  expect(capturedTotalCents({ ...row, taxInclusive: false })).toBe(ASKED + VAT);
});

it("retires an open page when the shop changes whether its prices include tax", async () => {
  const { checkout } = await opened();
  expect((await retirePendingCheckoutIfRepriced(ctx.db, ctx.shop.id, checkout)).status).toBe(
    "pending",
  );
  await setShopSwitches(ctx.db, ctx.shop.id, { pricesIncludeTax: false });
  expect((await retirePendingCheckoutIfRepriced(ctx.db, ctx.shop.id, checkout)).status).toBe(
    "expired",
  );
  const [row] = await ctx.db.select().from(fareCheckouts).where(eq(fareCheckouts.id, checkout.id));
  expect(row?.status).toBe("expired");
});

it("saves an answer that matches the country as no answer, so a later address still decides", async () => {
  await setShopSwitches(ctx.db, ctx.shop.id, { pricesIncludeTax: true });
  expect((await getShopById(ctx.db, ctx.shop.id))?.pricesIncludeTax).toBeNull();
  await setShopSwitches(ctx.db, ctx.shop.id, { pricesIncludeTax: false });
  const shop = await getShopById(ctx.db, ctx.shop.id);
  expect(shop?.pricesIncludeTax).toBe(false);
  expect(shop && shopPricesIncludeTax(shop)).toBe(false);
});

async function taxOnEachSeat(checkoutId: string) {
  const rows = await ctx.db
    .select({ taxCents: checkoutBookingsOfEitherPurpose.taxCents })
    .from(checkoutBookingsOfEitherPurpose)
    .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId));
  return rows.map((row) => row.taxCents);
}

it("records no tax on any seat when Stripe reports none", async () => {
  const { checkout } = await opened();
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: checkout.stripeSessionId,
    settledTotalCents: ASKED,
  });
  expect(await taxOnEachSeat(checkout.id)).toEqual([0, 0]);
});

it("records each seat's own part of the tax", async () => {
  const { checkout } = await opened();
  await paid(checkout.stripeSessionId, ASKED, VAT);
  expect(await taxOnEachSeat(checkout.id)).toEqual([VAT / 2, VAT / 2]);
});
