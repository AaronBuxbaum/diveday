import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  startBookingCheckout,
} from "@/db/money/checkouts";
import {
  checkoutContextFor,
  REEF_PRICE_CENTS,
  startInput,
} from "@/db/money/checkouts.test-support";
import { fareCheckouts, shops } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const ASKED = REEF_PRICE_CENTS * 2;
const VAT = 6_248;

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let sessionId: string;

beforeEach(async () => {
  ctx = await checkoutContext();
  await ctx.db
    .update(shops)
    .set({ taxEnabled: true, addressCountry: "ES", pricesIncludeTax: null })
    .where(eq(shops.id, ctx.shop.id));
  const opened = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, ctx.bookingIds),
    fakeCheckout(),
  );
  if (!opened.ok) throw new Error(opened.reason);
  sessionId = opened.checkout.stripeSessionId;
});

const reports = (settledTotalCents: number, settledTaxCents: number | null) =>
  markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: sessionId,
    settledTotalCents,
    settledTaxCents,
  });

async function stored() {
  const [row] = await ctx.db
    .select()
    .from(fareCheckouts)
    .where(eq(fareCheckouts.stripeSessionId, sessionId));
  return row;
}

describe("a payment that lands on a checkout already closed", () => {
  beforeEach(async () => {
    await markCheckoutExpiredBySessionId(ctx.db, sessionId);
  });

  it("is kept for a refund, with nothing to review when Stripe says the total and the tax", async () => {
    expect(await reports(ASKED, VAT)).toBeNull();
    const row = await stored();
    expect(row).toMatchObject({
      status: "expired",
      settledTotalCents: ASKED,
      taxCents: VAT,
      paidAfterCloseCents: ASKED,
      collectionNeedsReview: false,
    });
    expect(row?.paidAfterCloseAt).toBeInstanceOf(Date);
  });

  it("needs a review when the shop charges tax and Stripe did not say how much", async () => {
    await reports(ASKED, null);
    expect(await stored()).toMatchObject({
      settledTotalCents: ASKED,
      taxCents: null,
      collectionNeedsReview: true,
    });
  });
});

describe("a second report on a checkout already paid", () => {
  beforeEach(async () => {
    await reports(ASKED, VAT);
    expect(await stored()).toMatchObject({ status: "completed", collectionNeedsReview: false });
  });

  it("changes nothing, however much it says", async () => {
    const before = await stored();
    await reports(ASKED * 2, VAT);
    expect(await stored()).toEqual(before);
  });

  it("asks for a review when it says more tax than was paid", async () => {
    await reports(ASKED, ASKED + 1);
    expect(await stored()).toMatchObject({
      settledTotalCents: ASKED,
      taxCents: VAT,
      collectionNeedsReview: true,
    });
  });
});
