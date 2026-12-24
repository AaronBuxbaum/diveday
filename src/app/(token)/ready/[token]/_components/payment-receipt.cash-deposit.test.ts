import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { applyInvoicePaid, createOrder } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { bookings } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { getReadyPageData } from "@/features/boarding/ready";
import { getOrderBookingContext } from "@/features/money/order-booking";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { liveSeat } from "@/test/ready-page";
import { setBookingPayment } from "@/test/seat-payment";
import { connectStripe } from "@/test/shop-facts/take-payments";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { unpaidSeatAt120 } from "@/test/substrate-fixtures/db/roster-payment-action.test-support";
import { resolvePaymentReceipt } from "./payment-receipt";

const ctx = fileScopedShopContext();

it("tells the diver the same balance as the desk after a cash deposit and an online rental", async () => {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("seat missing");
  await connectStripe(db, shop);
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId,
    status: "deposit_paid",
    amountCents: 3_000,
    currency: "usd",
    method: "cash",
  });
  const rental = await createOrder(
    db,
    {
      shopId: shop.id,
      personId: seat.personId,
      bookingId,
      createdByPersonId: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
      lineItems: [{ kind: "rental", description: "Full set", quantity: 1, unitAmountCents: 4_000 }],
    },
    fakeInvoicing(),
  );
  if (!rental.ok) throw new Error(rental.reason);
  advanceClock();
  await applyInvoicePaid(db, {
    stripeInvoiceId: invoiceIdOf(rental.order),
    amountPaidCents: rental.order.totalCents,
  });
  const desk = (await getOrderBookingContext(db, shop.id, bookingId))?.balanceOwedCents;
  expect(desk).toBe(9_000);
  const page = liveSeat(await getReadyPageData(db, bookingId));
  const receipt = await resolvePaymentReceipt(db, {
    shopId: shop.id,
    bookingId,
    returnedFromCheckout: false,
    fullPriceCents: 12_000,
    maySeeCreditBalance: false,
    loaded: page,
  });
  expect(receipt).toMatchObject({ isDeposit: true, balanceDueCents: desk });
});
