import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listUnfinished } from "@/db/platform/unfinished";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  paymentOperationIntents,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { unseededTestDb } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { recordCheckoutCollection } from "../collection-ledger";
import { markReconciliationHoldHandled } from "../payment-operations";
import { getBookingPayment, setBookingPaymentIfNotFinal } from "../payments";
import { recordStripeChargeRefund } from "./external";

async function partyWithCancelledCompanions(cancelled = 1) {
  const db = await unseededTestDb();
  const [shop] = await db
    .insert(shops)
    .values({ name: "Dash Shop", slug: "dash-shop", timezone: "UTC" })
    .returning();
  if (!shop) throw new Error("shop missing");
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Reef",
      startsAt: new Date("2031-09-01T12:00:00Z"),
      endsAt: new Date("2031-09-01T15:00:00Z"),
      capacity: 8,
      priceCents: 10_000,
    })
    .returning();
  if (!trip) throw new Error("trip missing");
  const seat = async (fullName: string) => {
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName })
      .returning();
    if (!person) throw new Error("person missing");
    const [booking] = await db
      .insert(bookings)
      .values({ shopId: shop.id, tripId: trip.id, personId: person.id, bookedAs: "diver" })
      .returning();
    if (!booking) throw new Error("booking missing");
    return booking;
  };
  const boarding = await seat("Pat Party");
  const companions: Awaited<ReturnType<typeof seat>>[] = [];
  for (let n = 0; n < cancelled; n++) companions.push(await seat(`Sam Second ${n}`));
  const seats = [boarding, ...companions];
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: shop.id,
      tripId: trip.id,
      currency: "usd",
      amountPerDiverCents: 10_000,
      totalCents: 10_000 * seats.length,
      settledTotalCents: 10_000 * seats.length,
      taxCents: 0,
      status: "completed",
      stripeAccountId: "acct_dash",
      stripeSessionId: "cs_dash",
      stripePaymentIntentId: "pi_dash",
      completedAt: new Date("2026-07-21T13:30:00Z"),
    })
    .returning();
  if (!checkout) throw new Error("checkout missing");
  for (const booking of seats)
    await db.insert(checkoutBookingsOfEitherPurpose).values({
      shopId: shop.id,
      checkoutId: checkout.id,
      bookingId: booking.id,
      tripCents: 10_000,
    });
  await db.transaction((tx) => recordCheckoutCollection(tx, shop.id, checkout.id));
  await db
    .update(bookings)
    .set({ status: "cancelled" })
    .where(
      inArray(
        bookings.id,
        companions.map((companion) => companion.id),
      ),
    );
  for (const booking of seats)
    await db.transaction((tx) =>
      setBookingPaymentIfNotFinal(tx, {
        shopId: shop.id,
        bookingId: booking.id,
        status: "paid",
        amountCents: 10_000,
        currency: "usd",
        provider: "stripe",
        providerRef: "cs_dash",
        operation: "checkout_settled",
        receiptSource: { checkoutId: checkout.id },
      }),
    );
  const refund = (amountRefundedCents: number) =>
    recordStripeChargeRefund(db, {
      stripeAccountId: "acct_dash",
      paymentIntentId: "pi_dash",
      chargeId: "ch_dash",
      amountRefundedCents,
      occurredAt: new Date("2026-07-21T15:00:00Z"),
    });
  const companionHold = async () =>
    db
      .select({
        status: paymentOperationIntents.status,
        amountCents: paymentOperationIntents.amountCents,
      })
      .from(paymentOperationIntents)
      .where(
        inArray(
          paymentOperationIntents.bookingId,
          companions.map((companion) => companion.id),
        ),
      );
  const heldOnToday = async () =>
    (await listUnfinished(db, shop.id, "payment_operation", { olderThan: null })).map(
      (row) => row.paidAfterCancel?.amountCents,
    );
  const parked = async () =>
    (
      await db
        .select({
          errorMessage: paymentOperationIntents.errorMessage,
          amountCents: paymentOperationIntents.amountCents,
        })
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.stripeObjectId, "ch_dash"))
    ).map((row) => ({ errorMessage: row.errorMessage, amountCents: row.amountCents }));
  const cancelBoarding = async () => {
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: boarding.id,
      status: "refunded",
      amountCents: 0,
      currency: "usd",
      provider: "stripe",
      providerRef: "cs_dash",
      operation: "stripe_dashboard_refund",
    });
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, boarding.id));
  };
  const queue = () => listUnattributedRefunds(db, shop.id);
  const matchTo = async (
    target: { bookingId: string } | { holdId: string },
    options: { shopId?: string } = {},
  ) => {
    const [held] = await queue();
    if (!held) throw new Error("no parked refund");
    return attributeUnattributedRefund(db, {
      shopId: options.shopId ?? shop.id,
      intentId: held.intentId,
      actorPersonId: boarding.personId,
      target,
    });
  };
  return {
    db,
    shop,
    boarding,
    refund,
    companionHold,
    heldOnToday,
    parked,
    queue,
    matchTo,
    cancelBoarding,
  };
}

const boardingStillPaid = { status: "paid", amountCents: 10_000 };

describe("a dashboard refund on a party checkout whose companion was canceled before it paid", () => {
  it("of exactly the held share leaves the boarding diver paid and clears the companion's hold", async () => {
    const f = await partyWithCancelledCompanions();
    expect(await f.companionHold()).toEqual([{ status: "started", amountCents: 10_000 }]);

    expect(await f.refund(10_000)).toEqual({ status: "checkout_refunded" });

    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject(
      boardingStillPaid,
    );
    expect(await f.companionHold()).toEqual([{ status: "succeeded", amountCents: 0 }]);
    expect(await f.parked()).toEqual([]);
  });

  it("of the held share in two parts clears the companion's hold", async () => {
    const f = await partyWithCancelledCompanions();

    expect(await f.refund(6_000)).toEqual({ status: "checkout_refunded" });
    expect(await f.refund(10_000)).toEqual({ status: "checkout_refunded" });

    expect(await f.companionHold()).toEqual([{ status: "succeeded", amountCents: 0 }]);
    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject(
      boardingStillPaid,
    );
    expect(await f.parked()).toEqual([]);
    expect(await f.heldOnToday()).toEqual([]);
  });

  it("of the held share less a kept fee leaves the fee held and the boarding diver paid", async () => {
    const f = await partyWithCancelledCompanions();

    expect(await f.refund(8_000)).toEqual({ status: "checkout_refunded" });

    expect(await f.companionHold()).toEqual([{ status: "started", amountCents: 2_000 }]);
    expect(await f.heldOnToday()).toEqual([2_000]);
    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject(
      boardingStillPaid,
    );
    expect(await f.parked()).toEqual([]);
  });

  it("replayed changes the hold once", async () => {
    const f = await partyWithCancelledCompanions();

    expect(await f.refund(6_000)).toEqual({ status: "checkout_refunded" });
    expect(await f.refund(6_000)).toEqual({ status: "already_recorded" });

    expect(await f.companionHold()).toEqual([{ status: "started", amountCents: 4_000 }]);
    expect(await f.parked()).toEqual([]);
  });

  it("of more than the hold still holds is parked for the desk to match and reverses no seat", async () => {
    const f = await partyWithCancelledCompanions();

    expect(await f.refund(6_000)).toEqual({ status: "checkout_refunded" });
    expect(await f.refund(11_000)).toEqual({ status: "checkout_unattributed" });

    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject(
      boardingStillPaid,
    );
    expect(await f.companionHold()).toEqual([{ status: "started", amountCents: 4_000 }]);
    expect(await f.parked()).toEqual([
      { errorMessage: "unattributed_refund:11000", amountCents: 5_000 },
    ]);
  });

  it("of part of the charge with two companions held is parked for the desk to match", async () => {
    const f = await partyWithCancelledCompanions(2);

    expect(await f.refund(10_000)).toEqual({ status: "checkout_unattributed" });

    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject(
      boardingStillPaid,
    );
    expect((await f.companionHold()).map((hold) => hold.status)).toEqual(["started", "started"]);
    expect(await f.parked()).toEqual([
      { errorMessage: "unattributed_refund:10000", amountCents: 10_000 },
    ]);
  });

  it("of the whole charge clears the hold and refunds the boarding diver", async () => {
    const f = await partyWithCancelledCompanions();

    expect(await f.refund(20_000)).toEqual({ status: "checkout_refunded" });

    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject({
      status: "refunded",
      amountCents: 0,
    });
    expect((await f.companionHold()).map((hold) => hold.status)).toEqual(["succeeded"]);
  });
});

describe("a parked dashboard refund on a party with two companions canceled before it paid", () => {
  const amounts = (rows: { amountCents: number | null }[]) =>
    rows.map((row) => row.amountCents).sort();

  it("offers each canceled seat's hold and draws down the one the desk picks", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.refund(10_000);
    const [parked] = await f.queue();
    expect(parked?.seats.map((seat) => seat.diverName)).toEqual(["Pat Party"]);
    expect(parked?.cancelledSeats).toEqual([
      { holdId: expect.any(String), diverName: "Sam Second 0", heldCents: 10_000 },
      { holdId: expect.any(String), diverName: "Sam Second 1", heldCents: 10_000 },
    ]);

    expect(await f.matchTo({ holdId: parked?.cancelledSeats[0]?.holdId ?? "" })).toEqual({
      status: "attributed",
      remainingCents: 0,
    });

    expect((await f.companionHold()).map((hold) => hold.status).sort()).toEqual([
      "started",
      "succeeded",
    ]);
    expect(await f.heldOnToday()).toEqual([10_000]);
    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject(
      boardingStillPaid,
    );
    expect(await f.queue()).toEqual([]);
  });

  it("leaves what the refund did not cover on the hold", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.refund(6_000);
    const [parked] = await f.queue();
    await f.matchTo({ holdId: parked?.cancelledSeats[0]?.holdId ?? "" });
    expect(amounts(await f.companionHold())).toEqual([10_000, 4_000]);
  });

  it("matches a one-cent refund to a canceled seat's hold", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.refund(1);
    const [parked] = await f.queue();
    expect(await f.matchTo({ holdId: parked?.cancelledSeats[0]?.holdId ?? "" })).toEqual({
      status: "attributed",
      remainingCents: 0,
    });
    expect(amounts(await f.companionHold())).toEqual([10_000, 9_999]);
  });

  it("keeps the last cent on a live seat, then takes it, then finds nothing held", async () => {
    const f = await partyWithCancelledCompanions(2);
    const bookingId = f.boarding.id;
    await f.refund(9_999);
    await f.matchTo({ bookingId });
    expect(await getBookingPayment(f.db, f.shop.id, bookingId)).toMatchObject({
      status: "partly_refunded",
      amountCents: 1,
    });
    await f.refund(15_000);
    expect(await f.matchTo({ bookingId })).toEqual({ status: "attributed", remainingCents: 5_000 });
    expect(await f.matchTo({ bookingId })).toEqual({ status: "nothing_held" });
  });

  it("still offers a hold with one cent left on it", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.refund(9_999);
    const [parked] = await f.queue();
    const holdId = parked?.cancelledSeats[0]?.holdId ?? "";
    await f.matchTo({ holdId });
    await f.refund(20_000);
    const [again] = await f.queue();
    expect(again?.cancelledSeats).toContainEqual(expect.objectContaining({ holdId, heldCents: 1 }));
  });

  it("keeps the rest of a larger refund waiting, and never spends a closed hold twice", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.refund(15_000);
    const [parked] = await f.queue();
    const holdId = parked?.cancelledSeats[0]?.holdId ?? "";
    expect(await f.matchTo({ holdId })).toEqual({ status: "attributed", remainingCents: 5_000 });
    expect(await f.matchTo({ holdId })).toEqual({ status: "nothing_held" });
    expect((await f.queue()).map((row) => [row.amountCents, row.cancelledSeats.length])).toEqual([
      [5_000, 1],
    ]);
  });

  it("refuses the parked refund itself as a hold, and another shop's match", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.refund(10_000);
    const [parked] = await f.queue();
    expect(await f.matchTo({ holdId: parked?.intentId ?? "" })).toEqual({
      status: "not_on_checkout",
    });
    expect(
      await f.matchTo(
        { holdId: parked?.cancelledSeats[0]?.holdId ?? "" },
        { shopId: "99999999-8888-4777-8666-555555555555" },
      ),
    ).toEqual({ status: "not_found" });
    expect(amounts(await f.companionHold())).toEqual([10_000, 10_000]);
  });

  it("waits for the desk when only canceled seats still hold the money", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.cancelBoarding();
    expect(await f.refund(10_000)).toEqual({ status: "checkout_unattributed" });
    expect((await f.queue())[0]).toMatchObject({
      amountCents: 10_000,
      seats: [],
      cancelledSeats: [{ heldCents: 10_000 }, { heldCents: 10_000 }],
    });
  });

  it("closes every hold when the refund covers all of them and no seat holds money", async () => {
    const f = await partyWithCancelledCompanions(2);
    await f.cancelBoarding();
    expect(await f.refund(20_000)).toEqual({ status: "checkout_unattributed" });
    expect((await f.companionHold()).map((hold) => hold.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
    expect(await f.parked()).toEqual([]);
  });
});

describe("a dashboard refund after the desk marked a canceled seat's held money handled", () => {
  const handled = async (cancelled: number) => {
    const f = await partyWithCancelledCompanions(cancelled);
    const [row] = await listUnfinished(f.db, f.shop.id, "payment_operation", { olderThan: null });
    if (!row) throw new Error("no hold");
    await markReconciliationHoldHandled(f.db, {
      shopId: f.shop.id,
      holdId: row.intent.id,
      actorPersonId: f.boarding.personId,
    });
    return { ...f, holdId: row.intent.id };
  };

  it("asks the desk which seat it was for, and never refunds the boarding diver by itself", async () => {
    const f = await handled(1);
    expect(await f.heldOnToday()).toEqual([]);
    expect(await f.refund(10_000)).toEqual({ status: "checkout_unattributed" });
    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject(
      boardingStillPaid,
    );
    expect((await f.queue())[0]?.cancelledSeats.map((seat) => seat.holdId)).toEqual([f.holdId]);

    expect(await f.matchTo({ holdId: f.holdId })).toEqual({
      status: "attributed",
      remainingCents: 0,
    });
    expect(await f.companionHold()).toEqual([{ status: "succeeded", amountCents: 0 }]);
    expect(await f.queue()).toEqual([]);
  });

  it("draws it down directly when no other seat holds money, and never puts it back in the queue", async () => {
    const f = await handled(1);
    await f.cancelBoarding();
    expect(await f.refund(6_000)).toEqual({ status: "checkout_refunded" });
    expect(await f.companionHold()).toEqual([{ status: "succeeded", amountCents: 4_000 }]);
    expect(await f.heldOnToday()).toEqual([]);
  });
});
