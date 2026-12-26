import type { SQL } from "drizzle-orm";
import { expect, it } from "vitest";
import { cancelBooking, restoreBooking, selfCancelBooking } from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { refundCancelledSeat, refundOwedCancellationByCard } from "./owed-cancellation-refunds";
import { fails, listed, paidSeat, provider } from "./owed-seat.postgres.test-support";

describePostgres("the owed mark, second pass", () => {
  it("a refund Stripe fails while the owed list's button is clearing the mark stays listed", async () => {
    const pg = await postgresTestDb();
    const seat = await paidSeat(pg.db);
    const { shopId, bookingId } = seat;
    await selfCancelBooking(pg.db, { shopId, bookingId });
    const { checkout } = provider(async () => ({
      status: "refunded",
      refundId: `re_${seat.session}_1`,
    }));
    const webhookDb = pg.connect();
    let failed = false;
    const failOnce = async () => {
      if (failed || (await getBookingPayment(webhookDb, shopId, bookingId))?.status !== "refunded")
        return;
      failed = true;
      expect(await fails(webhookDb, seat)).toEqual({ status: "reversed" });
    };
    // Stripe's failure commits after the refund is recorded and before the mark is cleared,
    // whether the clear is a bare update or a transaction.
    const button = new Proxy(pg.db, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key === "transaction")
          return async (...args: unknown[]) => {
            await failOnce();
            return Reflect.apply(value, target, args);
          };
        if (key !== "update") return typeof value === "function" ? value.bind(target) : value;
        return (table: unknown) =>
          table !== bookings
            ? Reflect.apply(value, target, [table])
            : {
                set: (values: Partial<typeof bookings.$inferInsert>) => ({
                  where: (where: SQL) => ({
                    returning: async () => {
                      await failOnce();
                      return target.update(bookings).set(values).where(where).returning();
                    },
                  }),
                }),
              };
      },
    });
    expect(
      await refundOwedCancellationByCard(button, { shopId, bookingId }, checkout),
    ).toMatchObject({ status: "refunded" });
    expect(failed).toBe(true);
    expect((await getBookingPayment(pg.db, shopId, bookingId))?.status).toBe("paid");
    expect(await listed(pg.db, shopId)).toEqual([["refund_failed", "diver"]]);
  });

  it("an undo while the refund was at Stripe does not turn a later forfeit into a failed refund", async () => {
    const pg = await postgresTestDb();
    const { shopId, bookingId } = await paidSeat(pg.db);
    await cancelBooking(pg.db, shopId, bookingId);
    const { checkout } = provider(async () => {
      expect(await restoreBooking(pg.connect(), shopId, bookingId)).toBe("restored");
      return { status: "failed" };
    });
    await refundCancelledSeat(pg.db, { shopId, bookingId, by: "shop" }, checkout);
    expect(await listed(pg.db, shopId)).toEqual([]);
    const late = new Date(nowMs() + 90 * HOUR_MS);
    expect(await selfCancelBooking(pg.db, { shopId, bookingId, now: late })).toMatchObject({
      ok: true,
    });
    expect(
      await refundCancelledSeat(pg.db, { shopId, bookingId, by: "diver", now: late }, checkout),
    ).toEqual({ status: "forfeit" });
    expect(await listed(pg.db, shopId)).toEqual([]);
  });
});
