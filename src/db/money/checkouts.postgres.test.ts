import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, checkoutsOfEitherPurpose, shops, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fakeCheckout } from "@/test/fakes";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import {
  markCheckoutPaidBySessionId,
  recordCheckoutPaymentIntent,
  startBookingCheckout,
} from "./checkouts";
import { getBookingPayment } from "./payments";
import { recordStripeChargeRefund } from "./refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

/**
 * The Stripe completion webhook against a writer that expires the same
 * checkout at the same instant.
 *
 * `markCheckoutPaidBySessionId` decides from the checkout's status whether a
 * completion may record money. Every writer that retires a pending checkout
 * (`setBookingParticipantType`, a reschedule, a cancellation) does so in its
 * own transaction, so the webhook must read that status under the row's lock
 * and complete only a row that is still `pending`. PGlite is single-connection
 * and can only replay the two writes one after the other; here the expiring
 * writer genuinely holds the checkout row while the webhook is mid-flight.
 *
 * ## Why the outcome, not the wait, is the assertion
 *
 * The gate below locks the checkout row, then expires it. Without the fix the
 * webhook's plain read does not block at all: it reads `pending`, its
 * unconditional `UPDATE... WHERE id = $1` parks on the gate's lock, and when
 * the gate commits Postgres re-checks only `id`, so `completed` overwrites
 * `expired` and the booking is recorded paid at the retired session's price.
 * Measured: with the `.for("update")` and the `status = 'pending'` condition
 * both removed, this test fails, the webhook handing back a completed checkout
 * where it should have refused.
 */

const HOUR_MS = 60 * 60 * 1000;

async function pendingCheckout(db: AppDb) {
  const suffix = randomBytes(4).toString("hex");
  const [shop] = await db
    .insert(shops)
    .values({
      name: `Race Test Divers ${suffix}`,
      slug: `race-test-${suffix}`,
      timezone: "America/New_York",
    })
    .returning();
  if (!shop) throw new Error("shop insert returned no row");
  const startsAt = new Date(nowDate().getTime() + 24 * HOUR_MS);
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Two-Tank Reef",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      capacity: 6,
      priceCents: 18_000,
    })
    .returning();
  if (!trip) throw new Error("trip insert returned no row");
  const accountId = `acct_${suffix}`;
  await upsertShopStripeAccount(db, shop.id, accountId);
  await setShopStripeAccountStatus(db, accountId, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Nora Quinn",
      email: "nora@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking refused: ${party.reason}`);
  const bookingId = party.bookings[0]?.bookingId;
  if (!bookingId) throw new Error("party returned no booking");
  const start = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: trip.id,
      bookingIds: [bookingId],
      customerEmail: "nora@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    fakeCheckout(),
  );
  if (!start.ok) throw new Error("checkout start failed");
  return { shopId: shop.id, bookingId, checkout: start.checkout };
}

describePostgres("checkout completion under real concurrency", () => {
  it("never completes a checkout another writer expired while the webhook was in flight", async () => {
    const pg = await postgresTestDb();
    const { shopId, bookingId, checkout } = await pendingCheckout(pg.db);

    // The expiring writer: it holds the checkout row and retires it, the way
    // `setBookingParticipantType` does when a diver's seat becomes a rider's.
    let expire!: () => void;
    const expireNow = new Promise<void>((resolve) => {
      expire = resolve;
    });
    let locked!: () => void;
    const lockedNow = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const expiring = pg.connect().transaction(async (tx) => {
      await tx
        .select({ id: checkoutsOfEitherPurpose.id })
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.id, checkout.id))
        .for("update");
      locked();
      await expireNow;
      await tx
        .update(checkoutsOfEitherPurpose)
        .set({ status: "expired" })
        .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    });
    await Promise.race([lockedNow, expiring]);

    // Stripe's completion for the same session arrives while the row is held.
    const webhook = markCheckoutPaidBySessionId(pg.connect(), {
      stripeSessionId: checkout.stripeSessionId,
    });
    await waitForLockWaiters(pg.db, 1);
    expire();
    await expiring;
    const result = await webhook;

    expect(result).toBeNull();
    const [row] = await pg.db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    expect(row?.status).toBe("expired");
    expect(row?.completedAt).toBeNull();
    expect(await getBookingPayment(pg.db, shopId, bookingId)).toBeNull();
  });

  it("locks the seats before the checkout, so an expiring writer and the webhook never deadlock", async () => {
    // The expiring writers (`setBookingParticipantType`, a
    // reschedule) lock the seat and then retire its checkout. The completion
    // used to lock the checkout first and reach the seat through the payment
    // gate, the opposite order: with each holding one row, Postgres killed one
    // of the two as a deadlock (40P01). Measured: with the completion's seat
    // lock removed, this test fails with "deadlock detected".
    const pg = await postgresTestDb();
    const { shopId, bookingId, checkout } = await pendingCheckout(pg.db);

    let expire!: () => void;
    const expireNow = new Promise<void>((resolve) => {
      expire = resolve;
    });
    let locked!: () => void;
    const lockedNow = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const expiring = pg.connect().transaction(async (tx) => {
      await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(eq(bookings.id, bookingId))
        .for("update");
      locked();
      await expireNow;
      await tx
        .update(checkoutsOfEitherPurpose)
        .set({ status: "expired" })
        .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    });
    await Promise.race([lockedNow, expiring]);

    const webhook = markCheckoutPaidBySessionId(pg.connect(), {
      stripeSessionId: checkout.stripeSessionId,
    });
    await waitForLockWaiters(pg.db, 1);
    expire();
    const [expired, completed] = await Promise.allSettled([expiring, webhook]);

    expect(expired.status).toBe("fulfilled");
    expect(completed).toEqual({ status: "fulfilled", value: null });
    const [row] = await pg.db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    expect(row?.status).toBe("expired");
    expect(await getBookingPayment(pg.db, shopId, bookingId)).toBeNull();
  });

  it("records a dashboard refund against a seat another writer holds without deadlocking", async () => {
    // `charge.refunded` used to
    // lock the checkout and then the seat, while DiveDay's own refund writes
    // the seat and then counts the money on the checkout. Measured: with the
    // seat lock in `applyStripeChargeRefund` removed, this fails with
    // "deadlock detected".
    const pg = await postgresTestDb();
    const { shopId, bookingId, checkout } = await pendingCheckout(pg.db);
    await markCheckoutPaidBySessionId(pg.db, { stripeSessionId: checkout.stripeSessionId });
    await recordCheckoutPaymentIntent(pg.db, {
      stripeSessionId: checkout.stripeSessionId,
      paymentIntentId: "pi_race",
    });

    let count!: () => void;
    const countNow = new Promise<void>((resolve) => {
      count = resolve;
    });
    let locked!: () => void;
    const lockedNow = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const seatFirst = pg.connect().transaction(async (tx) => {
      await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(eq(bookings.id, bookingId))
        .for("update");
      locked();
      await countNow;
      await tx
        .update(checkoutsOfEitherPurpose)
        .set({ refundedCents: sql`${checkoutsOfEitherPurpose.refundedCents}` })
        .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    });
    await Promise.race([lockedNow, seatFirst]);

    const webhook = recordStripeChargeRefund(pg.connect(), {
      stripeAccountId: checkout.stripeAccountId,
      paymentIntentId: "pi_race",
      amountRefundedCents: 5_000,
      chargeId: "ch_race",
      occurredAt: nowDate(),
    });
    await waitForLockWaiters(pg.db, 1);
    count();
    const [held, refunded] = await Promise.allSettled([seatFirst, webhook]);

    expect(held.status).toBe("fulfilled");
    expect(refunded).toEqual({ status: "fulfilled", value: { status: "checkout_refunded" } });
    expect((await getBookingPayment(pg.db, shopId, bookingId))?.status).toBe("partly_refunded");
  });
});
