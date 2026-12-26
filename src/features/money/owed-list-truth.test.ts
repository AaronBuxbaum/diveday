import { describe, expect, it } from "vitest";
import { restoreBooking, selfCancelBooking } from "@/db/bookings/bookings";
import { listUnfinished } from "@/db/platform/unfinished";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { fileScopedShopContext } from "@/test/db";
import {
  markCancellationRefundOwed,
  markOwedCancellationReturned,
  refundCancelledSeat,
} from "./owed-cancellation-refunds";
import { cancelledSeat, checkout } from "./owed-seat.test-support";

const ctx = fileScopedShopContext();

async function owed(shopId: string) {
  return listUnfinished(ctx.db, shopId, "owed_cancellation_refund");
}

describe("what the owed list says between the cancel and the refund", () => {
  it("says a counter-paid seat was paid at the counter, not that a card refund failed", async () => {
    const { shopId, bookingId } = await cancelledSeat(ctx, "counter");
    expect(await owed(shopId)).toMatchObject([
      { bookingId, byCard: false, reason: "counter_payment" },
    ]);
  });

  for (const by of ["diver", "shop"] as const) {
    it(`lists nothing and takes no hand return while the card refund is at Stripe (${by} cancelled)`, async () => {
      const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "card", 48, by);
      const personId = (await listStaff(db, shopId))[0]?.person.id ?? "";
      expect(await owed(shopId)).toMatchObject([{ bookingId, byCard: true }]);
      const during: unknown[] = [];
      const outcome = await refundCancelledSeat(
        db,
        { shopId, bookingId, by, now: insideWindow },
        {
          ...checkout({ status: "refunded", refundId: "re_ok" }),
          refundCheckoutSession: async () => {
            during.push(await owed(shopId));
            during.push(
              await markOwedCancellationReturned(db, {
                shopId,
                bookingId,
                personId,
                note: "Given back by hand",
              }),
            );
            return { status: "refunded", refundId: "re_ok" };
          },
        },
      );
      expect(during).toEqual([[], "refund_pending"]);
      expect(outcome).toMatchObject({ status: "refunded" });
      expect(await owed(shopId)).toEqual([]);
    });
  }

  it("lists the seat again once Stripe says no, and takes the hand return", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "card");
    await refundCancelledSeat(
      db,
      { shopId, bookingId, by: "diver", now: insideWindow },
      checkout({ status: "failed" }),
    );
    expect(await owed(shopId)).toMatchObject([{ bookingId, reason: "refund_failed" }]);
    expect(
      await markOwedCancellationReturned(db, {
        shopId,
        bookingId,
        personId: (await listStaff(db, shopId))[0]?.person.id ?? "",
        note: "Given back by hand",
      }),
    ).toBe("returned");
    expect(await owed(shopId)).toEqual([]);
  });

  it("drops an older mark when a later cancel forfeits the money", async () => {
    const { db, shopId, bookingId, pastDeadline } = await cancelledSeat(ctx, "card");
    expect(await restoreBooking(db, shopId, bookingId)).toBe("restored");
    await markCancellationRefundOwed(db, {
      shopId,
      bookingId,
      reason: "refund_failed",
      by: "shop",
    });
    await selfCancelBooking(db, { shopId, bookingId, now: pastDeadline });
    expect(await owed(shopId)).toEqual([]);
  });
});
