import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookings, trips, tripsWithDeleted } from "@/db/schema";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { setBookingPayment } from "@/test/seat-payment";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { removeBookingAction } from "./roster-seating-actions";

const ctx = fileScopedShopContext();
const HOUR = 60 * 60 * 1000;

/** A $120 counter-paid seat on a boat leaving in 5 hours, past its 48-hour deadline. */
async function lateSeat() {
  const { db, shop } = ctx;
  const [seat] = await db
    .select({ id: bookings.id, tripId: bookings.tripId })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        eq(bookings.status, "booked"),
        eq(trips.status, "scheduled"),
      ),
    )
    .limit(1);
  if (!seat) throw new Error("no seat");
  await db
    .update(tripsWithDeleted)
    .set({
      startsAt: new Date(nowMs() + 5 * HOUR),
      endsAt: new Date(nowMs() + 9 * HOUR),
      cancellationWindowHours: 48,
    })
    .where(eq(tripsWithDeleted.id, seat.tripId));
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId: seat.id,
    status: "paid",
    amountCents: 12_000,
    currency: "usd",
  });
  const remove = async (email: string, choice: "refund" | "keep") => {
    await signInAsPerson(await seededStaffPersonId(db, shop.id, email));
    const form = new FormData();
    form.set("bookingId", seat.id);
    form.set("afterDeadline", choice);
    return redirectedTo(() => removeBookingAction(seat.tripId, form));
  };
  const listed = async () =>
    (await listUnfinished(db, shop.id, "owed_cancellation_refund"))
      .filter((row) => row.bookingId === seat.id)
      .map((row) => row.reason);
  const held = async () => (await getBookingPayment(db, shop.id, seat.id))?.status;
  return { remove, listed, held };
}

describe("Remove pressed again on a seat whose money is on the owed list", () => {
  it("keeps the refund the owner chose on the list after a double tap", async () => {
    const seat = await lateSeat();
    await seat.remove(SEEDED_OWNER_EMAIL, "refund");
    expect(await seat.listed()).toEqual(["counter_payment"]);
    await seat.remove(SEEDED_OWNER_EMAIL, "refund");
    expect(await seat.held()).toBe("paid");
    expect(await seat.listed()).toEqual(["counter_payment"]);
  });

  it("keeps a captain's removal waiting for the owner's decision when a stale roster removes it again", async () => {
    const seat = await lateSeat();
    await seat.remove(SEEDED_CAPTAIN_EMAIL, "refund");
    expect(await seat.listed()).toEqual(["crew_removed"]);
    await seat.remove(SEEDED_OWNER_EMAIL, "refund");
    expect(await seat.held()).toBe("paid");
    expect(await seat.listed()).toEqual(["crew_removed"]);
  });
});
