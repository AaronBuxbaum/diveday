import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadinessDetail } from "@/db/boarding/readiness";
import { applyInvoicePaid, createOrder } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { bookings, orders, tripRequirements } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { markPartyPaid, paymentMarkFactsForTrip } from "@/features/money/payment-marks";
import { getMonthlyReport } from "@/features/reports/reporting/store";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { connectStripe } from "@/test/shop-facts/take-payments";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import {
  moneyForm,
  unpaidSeatAt120,
} from "@/test/substrate-fixtures/db/roster-payment-action.test-support";
import { markPaymentAction } from "./roster-payment-actions";

const ctx = fileScopedShopContext();

async function rentalPaidOnline(refundedCents: number) {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("no trip");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  await db
    .insert(tripRequirements)
    .values({ shopId: shop.id, tripId: trip.id, requiresPayment: true })
    .onConflictDoUpdate({ target: tripRequirements.tripId, set: { requiresPayment: true } });
  const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("no seat");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await connectStripe(db, shop);
  const collectedSoFar = async () => {
    const report = await getMonthlyReport(
      db,
      shop.id,
      new Date(trip.startsAt.getTime() - DAY_MS),
      new Date(trip.startsAt.getTime() + DAY_MS),
    );
    return report.collectedCents ?? 0;
  };
  const collectedBefore = await collectedSoFar();
  const created = await createOrder(
    db,
    {
      shopId: shop.id,
      personId: seat.personId,
      bookingId,
      createdByPersonId: owner,
      lineItems: [{ kind: "rental", description: "BCD", quantity: 1, unitAmountCents: 4_000 }],
    },
    fakeInvoicing(),
  );
  if (!created.ok) throw new Error(created.reason);
  advanceClock();
  await applyInvoicePaid(db, {
    stripeInvoiceId: invoiceIdOf(created.order),
    amountPaidCents: 4_000,
  });
  if (refundedCents > 0) {
    const [order] = await db
      .update(orders)
      .set({ stripePaymentIntentId: "pi_rental" })
      .where(eq(orders.id, created.order.id))
      .returning();
    advanceClock();
    await recordStripeChargeRefund(db, {
      stripeAccountId: order?.stripeAccountId ?? "",
      paymentIntentId: "pi_rental",
      chargeId: "ch_rental",
      amountRefundedCents: refundedCents,
      occurredAt: nowDate(),
    });
  }
  await signInAsPerson(owner, { claims: { roles: ["owner"] } });
  const row = () => getBookingPayment(db, shop.id, bookingId);
  const mark = async (status: "paid" | "deposit_paid", amount: string) => {
    const form = moneyForm(bookingId, status, amount);
    form.set("paymentEntryId", (await row())?.id ?? "");
    advanceClock();
    return redirectedTo(() => markPaymentAction(trip.id, form));
  };
  const blockers = async () =>
    (await getBookingReadinessDetail(db, shop.id, bookingId))?.readiness.blockers
      .map((blocker) => blocker.code)
      .filter((code) => code.startsWith("payment"));
  const owed = async () =>
    (await paymentMarkFactsForTrip(db, shop.id, trip.id)).get(bookingId)?.balanceOwedCents ?? null;
  const reported = async () => (await collectedSoFar()) - collectedBefore;
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  const payAsParty = () =>
    markPartyPaid(db, {
      shopId: shop.id,
      tripId: trip.id,
      leadBookingId: bookingId,
      amountCents: 12_000,
      expectedOwedCents: 12_000,
      method: "cash",
      currency: "usd",
      recordedByPersonId: captain,
    });
  return { payAsParty, mark, row, blockers, owed, reported, captain };
}

describe("the desk's mark on a seat that paid only for a rental online", () => {
  it.each([
    ["whole", 0, 4_000],
    ["partly refunded", 1_000, 3_000],
  ])(
    "takes the fare in cash with the rental %s, counting each payment once",
    async (_state, refunded, rentalHeld) => {
      const seat = await rentalPaidOnline(refunded);
      expect(await seat.blockers()).toEqual(["payment_due"]);
      expect(await seat.owed()).toBe(12_000);
      expect(await seat.reported()).toBe(rentalHeld);
      await signInAsPerson(seat.captain);
      expect(await seat.mark("paid", "120.00")).toContain("notice=payment&");
      expect(await seat.row()).toMatchObject({
        status: "paid",
        provider: "mixed",
        amountCents: 12_000 + rentalHeld,
        manualHeldCents: 12_000,
      });
      expect(await seat.blockers()).toEqual([]);
      expect(await seat.reported()).toBe(12_000 + rentalHeld);
    },
  );

  it("asks for the right to write off when Paid is less than the fare, refund or not", async () => {
    const seat = await rentalPaidOnline(1_000);
    await signInAsPerson(seat.captain);
    expect(await seat.mark("paid", "1.00")).toContain("notice=payment-short");
    expect(await seat.mark("paid", "")).toContain("notice=payment-amount");
    expect(await seat.row()).toMatchObject({ status: "partly_refunded", amountCents: 3_000 });
    expect(await seat.blockers()).toEqual(["payment_due"]);
  });

  it.each([0, 1_000])(
    "lets the owner clear it with a blank Deposit paid (refunded: %d)",
    async (refunded) => {
      const seat = await rentalPaidOnline(refunded);
      expect(await seat.mark("deposit_paid", "")).toContain("notice=payment&");
      expect(await seat.row()).toMatchObject({
        status: "deposit_paid",
        amountCents: 4_000 - refunded,
        manualHeldCents: 0,
      });
      expect(await seat.blockers()).toEqual([]);
      expect(await seat.reported()).toBe(4_000 - refunded);
    },
  );

  it("asks crew for the amount on a blank Deposit paid, as on an unpaid seat", async () => {
    const seat = await rentalPaidOnline(0);
    await signInAsPerson(seat.captain);
    expect(await seat.mark("deposit_paid", "")).toContain("notice=payment-amount");
    expect(await seat.blockers()).toEqual(["payment_due"]);
  });

  it("takes the fare as a party payment beside a part-refunded rental", async () => {
    const seat = await rentalPaidOnline(1_000);
    expect(await seat.payAsParty()).toMatchObject({ kind: "split", unspentCents: 0 });
    expect(await seat.row()).toMatchObject({
      status: "paid",
      amountCents: 15_000,
      manualHeldCents: 12_000,
    });
    expect(await seat.blockers()).toEqual([]);
  });
});
