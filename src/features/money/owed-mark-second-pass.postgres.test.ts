import { randomBytes } from "node:crypto";
import type { SQL } from "drizzle-orm";
import { expect, it } from "vitest";
import { cancelBooking, restoreBooking, selfCancelBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { getBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookings } from "@/db/schema";
import type { RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fakeCheckout } from "@/test/fakes";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import { setBookingPayment } from "@/test/seat-payment";
import { refundCancelledSeat, refundOwedCancellationByCard } from "./owed-cancellation-refunds";
import { recordStripeRefundFailure } from "./refund-failures";

const PRICE = 12_000;

async function paidSeat(db: AppDb) {
  const suffix = randomBytes(4).toString("hex");
  const { id: shopId } = await insertShop(db);
  const person = await insertPerson(db, shopId, { fullName: "Nora Quinn" });
  const trip = await insertTrip(db, shopId, {
    startsAt: new Date(nowMs() + 100 * HOUR_MS),
    endsAt: new Date(nowMs() + 104 * HOUR_MS),
    cancellationWindowHours: 48,
  });
  const { id: bookingId } = await insertBooking(db, {
    shopId,
    tripId: trip.id,
    personId: person.id,
  });
  const account = `acct_${suffix}`;
  await upsertShopStripeAccount(db, shopId, account);
  await setShopStripeAccountStatus(db, account, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const session = `cs_${suffix}`;
  const pi = `pi_${suffix}`;
  await openSeatCheckout(db, {
    shopId,
    tripId: trip.id,
    bookingIds: [bookingId],
    cents: PRICE,
    isDeposit: false,
    accountId: account,
    sessionId: session,
    paymentIntentId: pi,
    settledAt: nowDate(),
  });
  await setBookingPayment(db, {
    shopId,
    bookingId,
    status: "paid",
    amountCents: PRICE,
    currency: "usd",
    provider: "stripe",
    providerRef: session,
  });
  return { shopId, bookingId, account, session, pi };
}

function provider(answer: () => Promise<RefundCheckoutResult>) {
  const keys: string[] = [];
  const checkout = fakeCheckout({
    async refundCheckoutSession(_account, _ref, key) {
      keys.push(key);
      return answer();
    },
  });
  return { checkout, keys };
}

const fails = (
  db: Parameters<typeof recordStripeRefundFailure>[0],
  seat: Awaited<ReturnType<typeof paidSeat>>,
) =>
  recordStripeRefundFailure(
    db,
    {
      stripeAccountId: seat.account,
      paymentIntentId: seat.pi,
      refund: {
        id: `re_${seat.session}_1`,
        amountCents: PRICE,
        currency: "usd",
        status: "failed",
        failureReason: null,
      },
      occurredAt: nowDate(),
    },
    {
      findSource: async () => ({ status: "checkout_session", stripeSessionId: seat.session }),
    },
  );

const listed = async (db: AppDb, shopId: string) =>
  (await listUnfinished(db, shopId, "owed_cancellation_refund")).map((r) => [
    r.reason,
    r.cancelledBy,
  ]);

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
