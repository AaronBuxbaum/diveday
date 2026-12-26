import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { cancelBooking, selfCancelBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { getBookingPayment } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { refundCancelledSeat, refundOwedCancellationByCard } from "./owed-cancellation-refunds";
import { fails, listed, paidSeat, provider } from "./owed-seat.postgres.test-support";

/** `db` whose first transaction for which `when` holds waits for `before`. */
function hooked(db: AppDb, when: () => Promise<boolean>, before: () => Promise<void>) {
  let fired = false;
  const proxy = new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key !== "transaction") return typeof value === "function" ? value.bind(target) : value;
      return async (...args: unknown[]) => {
        if (!fired && (await when())) {
          fired = true;
          await before();
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
  return { db: proxy, fired: () => fired };
}

describePostgres("the owed mark under contention", () => {
  it("a refund Stripe fails while the refunding pass is dropping the mark stays listed", async () => {
    const pg = await postgresTestDb();
    const seat = await paidSeat(pg.db);
    const { shopId, bookingId } = seat;
    await selfCancelBooking(pg.db, { shopId, bookingId });
    const gate = Promise.withResolvers<void>();
    let webhook: Promise<unknown> | undefined;
    const webhookDb = pg.connect();
    const h = hooked(
      pg.db,
      async () => (await getBookingPayment(webhookDb, shopId, bookingId))?.status === "refunded",
      async () => {
        await new Promise<void>((wrote) => {
          webhook = webhookDb.transaction(async (tx) => {
            expect(await fails(tx, seat)).toEqual({ status: "reversed" });
            wrote();
            await gate.promise;
          });
        });
      },
    );
    const { checkout } = provider(async () => ({ status: "refunded", refundId: "re_1" }));
    const pass = refundCancelledSeat(h.db, { shopId, bookingId, by: "diver" }, checkout);
    await Promise.race([waitForLockWaiters(pg.connect(), 1).catch(() => {}), pass]);
    gate.resolve();
    expect(await pass).toMatchObject({ status: "refunded" });
    if (!h.fired()) await fails(pg.db, seat);
    await webhook;
    expect((await getBookingPayment(pg.db, shopId, bookingId))?.status).toBe("paid");
    expect(await listed(pg.db, shopId)).toEqual([["refund_failed", "diver"]]);
  });

  it("the owed list's refund button and the cancel's own refund send one reversal, and leave no mark", async () => {
    for (const first of ["cancel", "button"] as const) {
      const pg = await postgresTestDb();
      const { shopId, bookingId } = await paidSeat(pg.db);
      await cancelBooking(pg.db, shopId, bookingId);
      const atStripe = Promise.withResolvers<void>();
      const open = Promise.withResolvers<void>();
      const { checkout, keys } = provider(async () => {
        atStripe.resolve();
        await open.promise;
        return { status: "refunded", refundId: "re_1" };
      });
      const cancel = (db: AppDb) =>
        refundCancelledSeat(db, { shopId, bookingId, by: "shop" }, checkout);
      const button = (db: AppDb) =>
        refundOwedCancellationByCard(db, { shopId, bookingId }, checkout);
      const [one, two] = first === "cancel" ? [cancel, button] : [button, cancel];
      const winner = one(pg.connect());
      await atStripe.promise;
      expect(await two(pg.connect())).toEqual({ status: "in_progress" });
      expect(await listed(pg.db, shopId)).toEqual([]);
      open.resolve();
      expect((await winner).status).toBe("refunded");
      expect(keys).toHaveLength(1);
      expect(await listed(pg.db, shopId)).toEqual([]);
      const [row] = await pg.db.select().from(bookings).where(eq(bookings.id, bookingId));
      expect(row?.cancellationRefundOwedAt).toBeNull();
    }
  });
});
