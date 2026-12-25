import { expect, it } from "vitest";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { unpaidSeatAt120 } from "@/test/substrate-fixtures/db/roster-payment-action.test-support";
import { listTripReadiness } from "./load";

const ctx = fileScopedShopContext();

it("says a seat was also paid by hand only once cash sits beside the card payment", async () => {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  const money = async () => {
    const row = (await listTripReadiness(db, shop.id, trip.id)).find(
      ({ booking }) => booking.id === bookingId,
    );
    return row && [row.paymentProvider, row.paidByHandToo];
  };
  const pay = (amountCents: number, handHeldCents: number) =>
    setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "deposit_paid",
      currency: "usd",
      amountCents,
      handHeldCents,
      provider: "stripe",
      providerRef: "cs_readiness_payment",
    });

  expect(await money()).toEqual([null, false]);
  await pay(5_000, 0);
  expect(await money()).toEqual(["stripe", false]);
  await pay(7_000, 2_000);
  expect(await money()).toEqual(["stripe", true]);
});
