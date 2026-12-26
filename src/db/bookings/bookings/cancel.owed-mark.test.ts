import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { bookVisitor, seededContextFor } from "../bookings.test-support";
import { cancelBooking, selfCancelBooking } from "./cancel";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

type Paid = "by card" | "at the counter" | "not at all" | "waived";

async function seat(paid: Paid, windowHours: number | null = 48) {
  const { db, shop, open } = await seededContext();
  const booked = await bookVisitor(db, shop.id, open.id);
  if (!booked.ok) throw new Error("setup booking failed");
  const { bookingId } = booked;
  const startsAt = new Date(nowDate().getTime() + 100 * HOUR_MS);
  await db
    .update(tripsWithDeleted)
    .set({
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      cancellationWindowHours: windowHours,
    })
    .where(eq(tripsWithDeleted.id, open.id));
  if (paid !== "not at all") {
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: paid === "waived" ? "waived" : "paid",
      amountCents: paid === "waived" ? null : 12_000,
      currency: "usd",
      ...(paid === "by card" ? { provider: "stripe", providerRef: "cs_owed_mark" } : {}),
    });
  }
  const mark = async () => {
    const [row] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    return row && [row.cancellationRefundOwedReason, row.cancellationRefundOwedBy];
  };
  return { db, shopId: shop.id, bookingId, mark, late: new Date(startsAt.getTime() - HOUR_MS) };
}

describe("the mark a cancel leaves on a seat that still holds money", () => {
  it.each([
    { paid: "by card", windowHours: 48, reason: "refund_failed" },
    { paid: "at the counter", windowHours: 48, reason: "counter_payment" },
    { paid: "by card", windowHours: null, reason: "no_policy" },
  ] as const)("paid $paid, window $windowHours: $reason", async ({ paid, windowHours, reason }) => {
    const { db, shopId, bookingId, mark } = await seat(paid, windowHours);
    await cancelBooking(db, shopId, bookingId);
    expect(await mark()).toEqual([reason, "shop"]);
  });

  it("names the diver when they cancel their own seat", async () => {
    const { db, shopId, bookingId, mark } = await seat("by card");
    await selfCancelBooking(db, { shopId, bookingId });
    expect(await mark()).toEqual(["refund_failed", "diver"]);
  });

  it("asks for a decision when the desk turned the diver away", async () => {
    const { db, shopId, bookingId, mark } = await seat("by card");
    await db
      .update(bookings)
      .set({ status: "no_show", turnedAwayAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    await cancelBooking(db, shopId, bookingId);
    expect(await mark()).toEqual(["turned_away", "shop"]);
  });

  it.each(["not at all", "waived"] as const)("leaves none on a seat paid %s", async (paid) => {
    const { db, shopId, bookingId, mark } = await seat(paid);
    await cancelBooking(db, shopId, bookingId);
    expect(await mark()).toEqual([null, null]);
  });

  it("leaves none once the shop may keep the money", async () => {
    const kept = await seat("by card");
    await cancelBooking(kept.db, kept.shopId, kept.bookingId, { now: kept.late });
    expect(await kept.mark()).toEqual([null, null]);
  });

  it("keeps the reason a person must settle when the same seat is canceled again", async () => {
    const { db, shopId, bookingId, mark } = await seat("by card");
    await cancelBooking(db, shopId, bookingId);
    await db
      .update(bookings)
      .set({ cancellationRefundOwedReason: "crew_removed" })
      .where(eq(bookings.id, bookingId));
    await cancelBooking(db, shopId, bookingId);
    expect(await mark()).toEqual(["crew_removed", "shop"]);
  });
});
