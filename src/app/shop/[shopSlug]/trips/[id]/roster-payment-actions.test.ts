import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { getBookingPayment } from "@/db/money/payments";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { redirectedTo, SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  paymentForm,
  unpaidSeatAt120,
} from "@/test/substrate-fixtures/db/roster-payment-action.test-support";

const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import { markPaymentAction } from "./roster-payment-actions";

async function partlyRefundedSeat() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  const payment = await setBookingPayment(db, {
    shopId: shop.id,
    bookingId,
    status: "partly_refunded",
    amountCents: 9_000,
    manualHeldCents: 9_000,
    currency: "usd",
    method: "cash",
  });
  if (!payment) throw new Error("payment missing");
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await signInAsPerson(captain);
  return { db, shopId: shop.id, tripId: trip.id, bookingId, payment };
}

async function paymentRow(db: AppDb, shopId: string, bookingId: string) {
  return getBookingPayment(db, shopId, bookingId);
}

describe("the roster payment control on a part-refunded seat", () => {
  it("lands an unchanged submit, which posts no status, as the no-op it is", async () => {
    const { db, shopId, tripId, bookingId, payment } = await partlyRefundedSeat();
    const unchanged = paymentForm(bookingId, "partly_refunded");
    unchanged.delete("status");
    unchanged.set("paymentEntryId", payment.id);
    const to = await redirectedTo(() => markPaymentAction(tripId, unchanged));
    expect(to).toContain("notice=payment");
    expect(to).toContain(`bid=${bookingId}`);
    expect(await paymentRow(db, shopId, bookingId)).toEqual(payment);
  });

  it("refuses a posted part-refunded status, which no hand mark may set", async () => {
    const { db, shopId, tripId, bookingId, payment } = await partlyRefundedSeat();
    const posted = paymentForm(bookingId, "partly_refunded");
    posted.set("paymentEntryId", payment.id);
    expect(await redirectedTo(() => markPaymentAction(tripId, posted))).toContain("notice=invalid");
    expect(await paymentRow(db, shopId, bookingId)).toEqual(payment);
  });
});
