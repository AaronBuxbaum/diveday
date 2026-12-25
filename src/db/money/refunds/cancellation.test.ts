import { expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { createTrip } from "@/db/trips/trips";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { fakeCheckout, type RefundCall } from "../refunds.test-support";
import { refundBookingOnCancellation } from "./cancellation";

const ctx = fileScopedShopContext();

async function removedPastTheDeadline(
  held: Pick<Parameters<typeof setBookingPayment>[1], "provider" | "providerRef" | "amountCents">,
) {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const now = nowDate();
  const startsAt = new Date(now.getTime() + 2 * HOUR_MS);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Late Removal Two-Tank",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 8,
    cancellationWindowHours: 48,
  });
  if (!trip) throw new Error("test trip could not be created");
  const party = await createBookingParty(db, [
    { actor: "staff", shopId: shop.id, tripId: trip.id, fullName: "Lena Late" },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const { bookingId } = party.bookings[0];
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId,
    status: "paid",
    currency: "usd",
    ...held,
  });
  const calls: RefundCall[] = [];
  const outcome = await refundBookingOnCancellation(
    db,
    { shopId: shop.id, bookingId, now, afterDeadline: "refund" },
    fakeCheckout({ status: "refunded", refundId: "re_late" }, calls),
  );
  return { outcome, calls };
}

it.each([
  ["a dive package", { provider: "dive_package", amountCents: 0 }, { status: "forfeit" }],
  ["trip credit", { provider: "trip_credit", amountCents: 0 }, { status: "forfeit" }],
  [
    "cash",
    { provider: "cash", providerRef: "till_1", amountCents: 18_000 },
    { status: "manual", reason: "not_stripe" },
  ],
  [
    "a card charge of nothing",
    { provider: "stripe", providerRef: "cs_zero", amountCents: 0 },
    { status: "manual", reason: "not_refundable" },
  ],
])("sends no card refund for a late seat paid with %s", async (_paidWith, held, outcome) => {
  expect(await removedPastTheDeadline(held)).toEqual({ outcome, calls: [] });
});

it("sends back a late card payment down to its last cent", async () => {
  const late = await removedPastTheDeadline({
    provider: "stripe",
    providerRef: "cs_cent",
    amountCents: 1,
  });
  expect(late.outcome).toEqual({ status: "refunded", amountCents: 1 });
  expect(late.calls).toHaveLength(1);
});
