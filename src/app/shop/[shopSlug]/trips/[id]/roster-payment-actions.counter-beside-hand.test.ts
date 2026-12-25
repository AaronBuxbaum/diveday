import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadinessDetail } from "@/db/boarding/readiness";
import { createOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { takeRefundOffSeat } from "@/db/money/seat-give-back";
import {
  bookingPaymentEvents,
  bookings,
  type OrderLineItemKind,
  type PaymentStatus,
  tripRequirements,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { getMonthMoneyDetail } from "@/features/reports/report-lines/store";
import { getMonthlyReport } from "@/features/reports/reporting/store";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { settleReceipt } from "@/test/seat-payment";
import { connectStripe } from "@/test/shop-facts/take-payments";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  moneyForm,
  unpaidSeatAt120,
} from "@/test/substrate-fixtures/db/roster-payment-action.test-support";
import { markPaymentAction } from "./roster-payment-actions";

const ctx = fileScopedShopContext();
const DAY = 86_400_000;
const invoicing = fakeInvoicing();

async function seatAtDesk() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("no trip");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("no seat");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await connectStripe(db, shop);
  await signInAsPerson(owner, { claims: { roles: ["owner"] } });
  const row = () => getBookingPayment(db, shop.id, bookingId);
  const mark = async (status: PaymentStatus, amount: string) => {
    const form = moneyForm(bookingId, status, amount);
    form.set("paymentEntryId", (await row())?.id ?? "");
    advanceClock();
    return redirectedTo(() => markPaymentAction(trip.id, form));
  };
  const counterInvoice = async (kind: OrderLineItemKind, cents: number) => {
    const created = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: seat.personId,
        bookingId,
        createdByPersonId: owner,
        lineItems: [{ kind, description: kind, quantity: 1, unitAmountCents: cents }],
      },
      invoicing,
    );
    if (!created.ok) throw new Error(created.reason);
    advanceClock();
    return recordPaymentOnOpenOrder(
      db,
      { shopId: shop.id, orderId: created.order.id, actorPersonId: owner, collection: "cash" },
      invoicing,
    );
  };
  const deposit = async (cents: number) => {
    advanceClock();
    await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId,
        status: "deposit_paid",
        amountCents: cents,
        currency: "usd",
        provider: "stripe",
        providerRef: `cs_counter_beside_${bookingId}`,
      }),
    );
  };
  const cashLines = async (startUtc: Date, endUtc: Date) => {
    const { lines } = await getMonthMoneyDetail(db, {
      shopId: shop.id,
      startUtc,
      endUtc,
      now: nowDate(),
      shopMoney: { currency: "usd", timeZone: "UTC" },
    });
    return lines.reduce((sum, line) => sum + line.cents, 0);
  };
  const collected = async () =>
    (
      await getMonthlyReport(
        db,
        shop.id,
        new Date(trip.startsAt.getTime() - DAY),
        new Date(trip.startsAt.getTime() + DAY),
      )
    ).collectedCents ?? 0;
  return { tripId: trip.id, db, shop, mark, row, counterInvoice, deposit, cashLines, collected };
}

describe("cash rung up at the counter beside a hand mark", () => {
  it("counts the fare rung up at the counter after a rental and a blank Deposit paid", async () => {
    const s = await seatAtDesk();
    await s.counterInvoice("rental", 1_500);
    await s.mark("deposit_paid", "");
    const before = await s.collected();
    expect(await s.counterInvoice("trip_fee", 12_000)).toMatchObject({ ok: true });
    expect((await s.collected()) - before).toBe(12_000);
    expect(await s.row()).toMatchObject({ status: "paid", amountCents: 13_500 });
  });

  it("clears a seat whose fare is rung up at the counter after its card and cash went back", async () => {
    const s = await seatAtDesk();
    await s.deposit(5_000);
    await s.mark("deposit_paid", "20.00");
    const seat = await s.row();
    if (!seat) throw new Error("no seat payment");
    const [line] = (await s.db.select().from(bookingPaymentEvents)).filter(
      (e) => e.bookingId === seat.bookingId && e.checkoutId,
    );
    advanceClock();
    await s.db.transaction((tx) =>
      takeRefundOffSeat(tx, {
        shopId: s.shop.id,
        bookingId: seat.bookingId,
        from: { checkoutId: line?.checkoutId ?? "" },
        cents: 5_000,
        operation: "stripe_dashboard_refund",
      }),
    );
    await s.mark("unpaid", "");
    await s.db
      .insert(tripRequirements)
      .values({ shopId: s.shop.id, tripId: s.tripId, requiresPayment: true })
      .onConflictDoUpdate({ target: tripRequirements.tripId, set: { requiresPayment: true } });
    expect((await s.row())?.status).toBe("unpaid");
    expect(await s.counterInvoice("trip_fee", 12_000)).toMatchObject({ ok: true });
    const blockers = async () =>
      (await getBookingReadinessDetail(s.db, s.shop.id, seat.bookingId))?.readiness.blockers.map(
        (blocker) => blocker.code,
      );
    expect(await blockers()).not.toContain("payment_due");
    expect(await s.row()).toMatchObject({ status: "paid", amountCents: 12_000 });
  });

  it.each([
    ["the rest in cash", "90.00"],
    ["a blank Paid", ""],
  ])("keeps cash in the period it was taken when %s comes later", async (_what, later) => {
    const s = await seatAtDesk();
    const start = new Date(nowDate().getTime());
    const before = await s.cashLines(start, new Date(start.getTime() + 10 * DAY));
    await s.mark("deposit_paid", "30.00");
    advanceClock(DAY);
    const monthEnd = nowDate();
    expect((await s.cashLines(start, monthEnd)) - before).toBe(3_000);
    advanceClock(DAY);
    await s.mark("paid", later);
    expect((await s.row())?.status).toBe("paid");
    expect((await s.cashLines(start, monthEnd)) - before).toBe(3_000);
  });

  it("counts a fare invoice paid at the counter on a seat paid by card and cash", async () => {
    const s = await seatAtDesk();
    await s.deposit(5_000);
    await s.mark("deposit_paid", "20.00");
    const before = await s.collected();
    expect(await s.counterInvoice("trip_fee", 5_000)).toMatchObject({ ok: true });
    const seat = await s.row();
    expect((await s.collected()) - before).toBe(5_000);
    expect(seat).toMatchObject({ status: "paid", amountCents: 12_000, handHeldCents: 2_000 });
  });

  it("does not call a counter-only seat paid by card after a blank Deposit paid", async () => {
    const s = await seatAtDesk();
    await s.counterInvoice("rental", 1_500);
    await s.mark("deposit_paid", "");
    const seat = await s.row();
    expect(seat).toMatchObject({ provider: "cash", alsoByHand: false, amountCents: 1_500 });
  });
});
