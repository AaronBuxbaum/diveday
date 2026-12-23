import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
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
import { fareCheckouts, shops } from "@/db/schema";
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
