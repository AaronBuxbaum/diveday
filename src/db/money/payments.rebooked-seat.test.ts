import "@/test/harness";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { recheckCollectionReview } from "@/db/money/checkouts/settle";
import { markReconciliationHoldHandled } from "@/db/money/payment-operations";
import { listUnfinished } from "@/db/platform/unfinished";
import { paymentOperationIntents } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import {
  type ChargeName,
  DEPOSIT_CENTS,
  type MoneyWorld,
  openMoneyWorld,
  REST_CENTS,
} from "@/test/seat-money-world";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
const SMALL = 500;

async function paymentBlockers(world: MoneyWorld) {
  await upsertTripRequirements(ctx.db, {
    shopId: world.shopId,
    tripId: world.tripId,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
  });
  const readiness = await getBookingReadiness(ctx.db, world.shopId, world.seatIds.ana);
  return readiness?.blockers.map(({ code }) => code).filter((code) => code.startsWith("payment"));
}

describe("an old refund that fails after its seat was handed back by hand", () => {
  async function handedBack(name: ChargeName) {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, name, REST_CENTS);
    await world.chargeRefunded(ctx.db, name, SMALL);
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.returnAfterCancel(ctx.db, "ana");
    return world;
  }
  const smallRefundFails = (world: MoneyWorld, name: ChargeName) =>
    world.refundFailed(ctx.db, name, { id: "re_small", cents: SMALL });

  it.each([
    ["balance", "restore"],
    ["balance", "rebook"],
    ["invoice", "restore"],
    ["invoice", "rebook"],
  ] as const)(
    "pays nothing toward a %s seat after %s, and a new deposit lands",
    async (name, reopen) => {
      const world = await handedBack(name);
      await world[reopen](ctx.db, "ana");
      await smallRefundFails(world, name);
      expect((await world.books(ctx.db)).seats.ana).toMatchObject({
        status: "refunded",
        heldCents: 0,
      });
      expect(await paymentBlockers(world)).toEqual(["payment_refunded"]);
      expect(await listUnfinished(ctx.db, world.shopId, "failed_refund")).toMatchObject([
        { amountCents: SMALL },
      ]);

      await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
      const books = await world.books(ctx.db);
      expect(books.waitingForDesk).toEqual({});
      expect(books.seats.ana).toMatchObject({ status: "deposit_paid", heldCents: DEPOSIT_CENTS });
    },
  );

  it("is still owed on the seat while it stays cancelled", async () => {
    const world = await handedBack("balance");
    await smallRefundFails(world, "balance");
    expect(await listUnfinished(ctx.db, world.shopId, "owed_cancellation_refund")).toMatchObject([
      { bookingId: world.seatIds.ana, amountCents: SMALL },
    ]);
  });
});

describe("a payment staff marked handled, settled again after the seat was booked again", () => {
  async function handledThenRebooked(reportedCents: number) {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.returnAfterCancel(ctx.db, "ana");
    await world.payOnline(ctx.db, "balance", reportedCents);
    const [hold] = await ctx.db
      .select()
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.bookingId, world.seatIds.ana),
          eq(paymentOperationIntents.status, "started"),
        ),
      );
    expect(
      await markReconciliationHoldHandled(ctx.db, {
        shopId: world.shopId,
        holdId: hold?.id ?? "",
        actorPersonId: await seededStaffPersonId(ctx.db, world.shopId, SEEDED_OWNER_EMAIL),
      }),
    ).toBe("handled");
    await world.rebook(ctx.db, "ana");
    return world;
  }
  const stillUnpaid = async (world: MoneyWorld) =>
    expect((await world.books(ctx.db)).seats.ana).toMatchObject({
      status: "refunded",
      heldCents: 0,
    });

  it("leaves the seat unpaid when Stripe repeats the message", async () => {
    const world = await handledThenRebooked(REST_CENTS);
    await world.payOnline(ctx.db, "balance", REST_CENTS);
    await stillUnpaid(world);
  });

  it("leaves the seat unpaid when the monthly re-read finds it", async () => {
    const over = REST_CENTS + SMALL;
    const world = await handledThenRebooked(over);
    await recheckCollectionReview(
      ctx.db,
      world.shopId,
      "usd",
      fakeCheckout({
        retrieveCheckoutSession: async () => ({
          status: "ok",
          session: {
            stripeSessionId: "cs_seat_money_balance",
            checkoutUrl: null,
            expiresAt: nowDate(),
            stripeStatus: "complete",
            paymentStatus: "paid",
            amountTotalCents: over,
            taxAmountCents: 0,
            stripeCustomerId: null,
          },
        }),
      }),
    );
    await stillUnpaid(world);
  });
});
