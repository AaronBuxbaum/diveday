import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { restoreBooking, selfCancelBooking } from "@/db/bookings/bookings";
import { startPaymentOperation } from "@/db/money/payment-operations";
import { listUnfinished } from "@/db/platform/unfinished";
import { paymentOperationIntents } from "@/db/schema";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  markOwedCancellationReturned,
  refundCancelledSeat,
  refundOwedCancellationByCard,
} from "./owed-cancellation-refunds";
import { cancelledSeat, checkout } from "./owed-seat.test-support";

const ctx = fileScopedShopContext();

async function owed(shopId: string) {
  return listUnfinished(ctx.db, shopId, "owed_cancellation_refund");
}

/** The server stopped during the Stripe call of the first cancel, an hour ago; Stripe never made the refund. */
async function stoppedMidRefund() {
  const seat = await cancelledSeat(ctx, "card");
  const { db, shopId, bookingId } = seat;
  const intent = await startPaymentOperation(db, { shopId, kind: "refund", bookingId });
  await db
    .update(paymentOperationIntents)
    .set({ startedAt: new Date(nowMs() - 60 * 60 * 1000) })
    .where(eq(paymentOperationIntents.id, intent.id));
  return seat;
}

describe("a refund whose server stopped mid-call", () => {
  it("waits on the payments-to-check list", async () => {
    const { db, shopId, bookingId } = await stoppedMidRefund();
    const stuck = await listUnfinished(db, shopId, "payment_operation");
    expect(stuck.some((row) => row.intent.bookingId === bookingId)).toBe(true);
  });

  it("puts the seat back on the owed list, unless Stripe had already named the refund", async () => {
    const { db, shopId, bookingId } = await stoppedMidRefund();
    expect(await owed(shopId)).toMatchObject([{ bookingId, reason: "refund_failed" }]);
    await db
      .update(paymentOperationIntents)
      .set({ stripeObjectId: "re_made" })
      .where(eq(paymentOperationIntents.bookingId, bookingId));
    expect(await owed(shopId)).toEqual([]);
  });

  it("does not hide what a later cancel of the same seat owes", async () => {
    const { db, shopId, bookingId, insideWindow } = await stoppedMidRefund();
    // The removal was a slip: the diver is put back, still paid, and cancels again in time.
    expect(await restoreBooking(db, shopId, bookingId)).toBe("restored");
    await selfCancelBooking(db, { shopId, bookingId, now: insideWindow });
    const outcome = await refundCancelledSeat(
      db,
      { shopId, bookingId, by: "diver", now: insideWindow },
      checkout({ status: "failed" }),
    );
    expect(outcome.status).toBe("failed");
    expect((await owed(shopId)).map((row) => row.reason)).toEqual(["refund_failed"]);
    expect(
      await markOwedCancellationReturned(db, {
        shopId,
        bookingId,
        personId: (await listStaff(db, shopId))[0]?.person.id ?? "",
        note: "Given back by hand",
      }),
    ).toBe("refund_pending");
    expect(
      await refundOwedCancellationByCard(
        db,
        { shopId, bookingId },
        checkout({ status: "refunded", refundId: "re_again" }),
      ),
    ).toMatchObject({ status: "refunded" });
    expect(await owed(shopId)).toEqual([]);
  });
});
