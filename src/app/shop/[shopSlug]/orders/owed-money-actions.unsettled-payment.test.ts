import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { listUnfinished } from "@/db/platform/unfinished";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

vi.mock("@/features/accounts/step-up", () => ({ hasRequiredStepUp: vi.fn(async () => true) }));

import { bookings } from "@/db/schema";
import { markCancellationRefundOwed } from "@/features/money/owed-cancellation-refunds";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { signInAsPerson } from "@/test/harness";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { setBookingPayment, settleReceipt } from "@/test/seat-payment";
import { markOwedCancellationReturnedAction } from "./owed-money-actions";

const ctx = fileScopedShopContext();

describe("Mark refunded on a cash seat whose online payment also landed after the cancel", () => {
  it("sends the desk to the payments that need a check", async () => {
    const { db, shop } = ctx;
    await signInAsPerson(await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL));
    const startsAt = new Date(nowMs() + 72 * HOUR_MS);
    const trip = await insertTrip(db, shop.id, {
      title: "Review reef",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      capacity: 6,
    });
    const person = await insertPerson(db, shop.id, { fullName: "Cash Carla" });
    const booking = await insertBooking(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
    });
    const seat = { shopId: shop.id, bookingId: booking.id };
    await setBookingPayment(db, { ...seat, status: "paid", amountCents: 10_000, currency: "usd" });
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id));
    await markCancellationRefundOwed(db, { ...seat, reason: "counter_payment", by: "diver" });
    await db.transaction((tx) =>
      settleReceipt(tx, {
        ...seat,
        status: "paid",
        amountCents: 10_000,
        currency: "usd",
        provider: "stripe",
        providerRef: "cs_after_cancel",
        operation: "checkout_settled",
      }),
    );
    const [owed] = await listUnfinished(db, shop.id, "owed_cancellation_refund");
    expect(owed).toMatchObject({ bookingId: booking.id, byCard: false });

    const form = new FormData();
    form.set("id", booking.id);
    const landed = await redirectedTo(() => markOwedCancellationReturnedAction(form));
    expect(landed).toBe(noticeUrl(shopPath(shop.slug, "orders"), "owed-refund-unsettled"));
  });
});
