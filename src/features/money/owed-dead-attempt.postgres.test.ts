import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { selfCancelBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { paymentOperationIntents } from "@/db/schema";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { refundCancelledSeat, refundOwedCancellationByCard } from "./owed-cancellation-refunds";
import { listed, paidSeat, provider } from "./owed-seat.postgres.test-support";

/** The process is killed while Stripe is being asked: nothing after the call ever runs. */
async function killedMidCall(
  db: AppDb,
  seat: { shopId: string; bookingId: string },
  press: (c: ReturnType<typeof provider>["checkout"]) => Promise<unknown>,
) {
  const asked = Promise.withResolvers<void>();
  const { checkout } = provider(() => {
    asked.resolve();
    return new Promise<never>(() => {});
  });
  void press(checkout);
  await asked.promise;
  // An hour passes; `started_at` is the database's own clock.
  const moved = await db
    .update(paymentOperationIntents)
    .set({ startedAt: new Date(nowMs() - HOUR_MS) })
    .where(
      and(
        eq(paymentOperationIntents.shopId, seat.shopId),
        eq(paymentOperationIntents.bookingId, seat.bookingId),
        eq(paymentOperationIntents.status, "started"),
      ),
    )
    .returning();
  expect(moved).toHaveLength(1);
  expect(moved[0]).toMatchObject({ stripeObjectId: null, errorMessage: null });
}

describePostgres("an owed seat whose refund attempt died an hour ago", () => {
  it("is back on the owed list after the owner's own press died, and a new press refunds it", async () => {
    const pg = await postgresTestDb();
    const seat = await paidSeat(pg.db);
    const { shopId, bookingId } = seat;
    await selfCancelBooking(pg.db, { shopId, bookingId });
    const no = provider(async () => ({ status: "failed" }));
    await refundCancelledSeat(pg.db, { shopId, bookingId, by: "diver" }, no.checkout);
    expect(await listed(pg.db, shopId)).toEqual([["refund_failed", "diver"]]);
    await killedMidCall(pg.db, seat, (c) =>
      refundOwedCancellationByCard(pg.connect(), { shopId, bookingId }, c),
    );
    expect(await listed(pg.db, shopId)).toEqual([["refund_failed", "diver"]]);
    const yes = provider(async () => ({ status: "refunded", refundId: `re_${seat.session}` }));
    expect(
      await refundOwedCancellationByCard(pg.db, { shopId, bookingId }, yes.checkout),
    ).toMatchObject({ status: "refunded" });
    // The dead attempt's row is still `started`; the refunded seat must not come back.
    expect(await listed(pg.db, shopId)).toEqual([]);
  });

  it("is listed when the cancel's own refund died", async () => {
    const pg = await postgresTestDb();
    const seat = await paidSeat(pg.db);
    const { shopId, bookingId } = seat;
    await selfCancelBooking(pg.db, { shopId, bookingId });
    await killedMidCall(pg.db, seat, (c) =>
      refundCancelledSeat(pg.connect(), { shopId, bookingId, by: "diver" }, c),
    );
    expect(await listed(pg.db, shopId)).toEqual([["refund_failed", "diver"]]);
  });
});
