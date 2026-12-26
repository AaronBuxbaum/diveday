import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { addPartySeat, createBooking } from "@/db/bookings/bookings";
import { createOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { bookings, tripsWithDeleted } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { connectStripe } from "@/test/shop-facts/take-payments";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { markPartyPaid, paymentMarkFactsForTrip, previewPartyPayment } from "./payment-marks";

const ctx = fileScopedShopContext();
const FARE = 12_000;

async function aPartyOfTwo() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: FARE })
    .where(eq(tripsWithDeleted.id, trip.id));
  const lead = await createBooking(db, {
    actor: "public",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Nora Quinn",
    email: "nora-counter-extra@example.com",
  });
  if (!lead.ok) throw new Error(lead.reason);
  const friend = await addPartySeat(db, {
    shopId: shop.id,
    leadBookingId: lead.bookingId,
    seatName: "Ada Quinn",
  });
  if (!friend.ok) throw new Error("friend refused");
  return { db, shop, trip, lead };
}

it("still takes a party's payment when one of them already paid cash for a rental at the counter", async () => {
  const { db, shop, trip, lead } = await aPartyOfTwo();
  const [leadSeat] = await db.select().from(bookings).where(eq(bookings.id, lead.bookingId));
  if (!leadSeat) throw new Error("lead missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await connectStripe(db, shop);
  const rental = await createOrder(
    db,
    {
      shopId: shop.id,
      personId: leadSeat.personId,
      bookingId: lead.bookingId,
      createdByPersonId: owner,
      lineItems: [
        { kind: "rental", description: "Mask and fins", quantity: 1, unitAmountCents: 1_500 },
      ],
    },
    fakeInvoicing(),
  );
  if (!rental.ok) throw new Error(rental.reason);
  advanceClock();
  await recordPaymentOnOpenOrder(
    db,
    { shopId: shop.id, orderId: rental.order.id, actorPersonId: owner, collection: "cash" },
    fakeInvoicing(),
  );
  expect((await paymentMarkFactsForTrip(db, shop.id, trip.id)).get(lead.bookingId)).toMatchObject({
    onlineHeldCents: 0,
    handHeldCents: 0,
    everPaidOnline: false,
  });
  const preview = await previewPartyPayment(db, {
    shopId: shop.id,
    tripId: trip.id,
    leadBookingId: lead.bookingId,
    amountCents: FARE,
  });
  expect(preview.kind).toBe("split");
  const paid = await markPartyPaid(db, {
    shopId: shop.id,
    tripId: trip.id,
    leadBookingId: lead.bookingId,
    amountCents: 2 * FARE,
    method: "cash",
    currency: "usd",
    recordedByPersonId: owner,
    expectedOwedCents: 2 * FARE,
  });
  expect(paid.kind).toBe("split");
  expect(await getBookingPayment(db, shop.id, lead.bookingId)).toMatchObject({
    status: "paid",
    amountCents: FARE + 1_500,
    handHeldCents: FARE,
  });
  const facts = async () =>
    (await paymentMarkFactsForTrip(db, shop.id, trip.id)).get(lead.bookingId);
  expect(await facts()).toMatchObject({ handHeldCents: FARE, everPaidOnline: false });
  advanceClock();
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId: lead.bookingId,
    status: "paid",
    amountCents: FARE,
    currency: "usd",
    provider: "stripe",
    providerRef: "cs_paid_online",
  });
  expect(await facts()).toMatchObject({ everPaidOnline: true });
});

it.each([
  ["takes the whole fare for a seat marked back to unpaid", null, "split"],
  ["refuses the party when a seat's trip credit was returned", "trip_credit_returned", "refused"],
] as const)("%s", async (_name, provider, kind) => {
  const { db, shop, trip, lead } = await aPartyOfTwo();
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId: lead.bookingId,
    status: "unpaid",
    currency: "usd",
    provider,
  });
  const preview = await previewPartyPayment(db, {
    shopId: shop.id,
    tripId: trip.id,
    leadBookingId: lead.bookingId,
    amountCents: 2 * FARE,
  });
  expect(preview.kind).toBe(kind);
});
