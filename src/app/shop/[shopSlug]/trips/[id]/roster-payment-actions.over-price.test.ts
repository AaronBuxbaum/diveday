import { describe, expect, it } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import type { PaymentStatus } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { redirectedTo, SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  moneyForm,
  unpaidSeatAt120,
} from "@/test/substrate-fixtures/db/roster-payment-action.test-support";

const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import { markPaymentAction } from "./roster-payment-actions";

async function crewOnSeatAt120(status: PaymentStatus, heldCents: number) {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  const payment = await setBookingPayment(db, {
    shopId: shop.id,
    bookingId,
    currency: "usd",
    status,
    amountCents: heldCents,
    manualHeldCents: heldCents,
    provider: null,
    method: heldCents > 0 ? "cash" : null,
  });
  if (!payment) throw new Error("payment missing");
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await signInAsPerson(captain, { claims: { roles: ["captain"] } });
  const mark = async (to: PaymentStatus, amount: string) => {
    const form = moneyForm(bookingId, to, amount);
    form.set("paymentEntryId", payment.id);
    return redirectedTo(() => markPaymentAction(trip.id, form));
  };
  return { mark, row: () => getBookingPayment(db, shop.id, bookingId) };
}

describe("a hand mark over the seat's price still saves", () => {
  it("records a tip on top of a $120 fare in full", async () => {
    const seat = await crewOnSeatAt120("unpaid", 0);

    expect(await seat.mark("paid", "135.00")).toContain("notice=payment");

    expect(await seat.row()).toMatchObject({ status: "paid", amountCents: 13_500 });
  });

  it("records a balance that overshoots after a hand deposit", async () => {
    const seat = await crewOnSeatAt120("deposit_paid", 3_000);

    expect(await seat.mark("paid", "100.00")).toContain("notice=payment");

    expect(await seat.row()).toMatchObject({ status: "paid", amountCents: 13_000 });
  });
});
