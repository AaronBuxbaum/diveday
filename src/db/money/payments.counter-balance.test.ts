import { beforeEach, describe, expect, it } from "vitest";
import { getOrder } from "@/db/money/orders";
import { refundBookingOnShopCancellation } from "@/db/money/refunds";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  type SeatPaidTwice,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();
const WHOLE_CENTS = DEPOSIT_CENTS + BALANCE_CENTS;

let two: SeatPaidTwice;

beforeEach(async () => {
  two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "counter");
  await two.pay("deposit");
  await two.pay("balance");
});

const heldAtTheDesk = () => ({ provider: "cash", providerRef: two.sessionIds.balance });

describe("a deposit paid online and the rest invoiced and taken in cash", () => {
  it("holds the deposit and the cash together", async () => {
    expect(await two.seat()).toMatchObject({
      ...heldAtTheDesk(),
      status: "paid",
      amountCents: WHOLE_CENTS,
    });
  });

  it("takes a dashboard refund of the deposit off the seat and leaves the cash", async () => {
    await two.refunded("deposit", DEPOSIT_CENTS);

    expect(await two.seat()).toMatchObject({
      ...heldAtTheDesk(),
      status: "partly_refunded",
      amountCents: BALANCE_CENTS,
    });
  });

  it("follows a deposit refunded in two parts", async () => {
    await two.refunded("deposit", 1_000);
    expect(await two.seat()).toMatchObject({
      ...heldAtTheDesk(),
      status: "partly_refunded",
      amountCents: WHOLE_CENTS - 1_000,
    });

    await two.refunded("deposit", DEPOSIT_CENTS);
    expect(await two.seat()).toMatchObject({ amountCents: BALANCE_CENTS });
  });

  it("puts the deposit back when its refund fails", async () => {
    await two.refunded("deposit", DEPOSIT_CENTS);
    await two.failed("deposit", "re_counter_deposit", DEPOSIT_CENTS);

    expect(await two.seat()).toMatchObject({
      ...heldAtTheDesk(),
      status: "paid",
      amountCents: WHOLE_CENTS,
    });
  });

  it("leaves the refund to the desk when the shop cancels, and asks Stripe for nothing", async () => {
    const asked: string[] = [];
    const refund = await refundBookingOnShopCancellation(
      ctx.db,
      { shopId: two.shopId, bookingId: two.bookingId },
      fakeCheckout({
        refundCheckoutSession: async (_account, sessionId) => {
          asked.push(sessionId);
          return { status: "refunded", refundId: "re_never" };
        },
      }),
    );

    expect(refund.status).toBe("manual");
    expect(asked).toEqual([]);
    expect(await two.seat()).toMatchObject({ status: "paid", amountCents: WHOLE_CENTS });
  });

  it("records only the invoice's own money on the order", async () => {
    const order = await getOrder(ctx.db, two.shopId, two.checkoutIds.balance);
    expect(order?.order.amountPaidCents).toBe(BALANCE_CENTS);
  });
});
