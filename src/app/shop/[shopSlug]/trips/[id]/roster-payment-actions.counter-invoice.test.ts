import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { bookings, type OrderLineItemKind } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { paymentMarkFactsForTrip } from "@/features/money/payment-marks";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { connectStripe } from "@/test/shop-facts/take-payments";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  moneyForm,
  unpaidSeatAt120,
} from "@/test/substrate-fixtures/db/roster-payment-action.test-support";
import { markPaymentAction } from "./roster-payment-actions";

const ctx = fileScopedShopContext();

/** A $120 seat whose invoice for `kind` was settled in cash at the counter, with the owner at the desk. */
async function counterPaidSeat(kind: OrderLineItemKind, cents: number) {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("seat missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await connectStripe(db, shop);
  const created = await createOrder(
    db,
    {
      shopId: shop.id,
      personId: seat.personId,
      bookingId,
      createdByPersonId: owner,
      lineItems: [{ kind, description: kind, quantity: 1, unitAmountCents: cents }],
    },
    fakeInvoicing(),
  );
  if (!created.ok) throw new Error(created.reason);
  advanceClock();
  const paid = await recordPaymentOnOpenOrder(
    db,
    { shopId: shop.id, orderId: created.order.id, actorPersonId: owner, collection: "cash" },
    fakeInvoicing(),
  );
  expect(paid).toMatchObject({ ok: true });
  await signInAsPerson(owner, { claims: { roles: ["owner"] } });
  const row = () => getBookingPayment(db, shop.id, bookingId);
  const mark = async (amount: string) => {
    const form = moneyForm(bookingId, "paid", amount);
    form.set("paymentEntryId", (await row())?.id ?? "");
    advanceClock();
    return redirectedTo(() => markPaymentAction(trip.id, form));
  };
  const owed = async () =>
    (await paymentMarkFactsForTrip(db, shop.id, trip.id)).get(bookingId)?.balanceOwedCents ?? null;
  return { mark, row, owed };
}

describe("a seat whose invoice was settled in cash at the counter", () => {
  it("lets the owner mark it Paid by hand after a courtesy price, as the deposit ADR says", async () => {
    const seat = await counterPaidSeat("trip_fee", 10_000);
    expect(await seat.owed()).toBe(2_000);
    expect(await seat.mark("")).not.toContain("payment-online");
    expect(await seat.row()).toMatchObject({
      status: "paid",
      provider: "cash",
      amountCents: 10_000,
      manualHeldCents: 0,
    });
  });

  it("takes the fare in cash on the roster after a rental was rung up first", async () => {
    const seat = await counterPaidSeat("rental", 1_500);
    expect(await seat.owed()).toBe(12_000);
    expect(await seat.mark("120.00")).not.toContain("payment-online");
    expect(await seat.row()).toMatchObject({
      status: "paid",
      amountCents: 13_500,
      manualHeldCents: 12_000,
    });
  });
});
