import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { listUnfinished } from "@/db/platform/unfinished";
import { tripsWithDeleted } from "@/db/schema";
import { setTripStatus } from "@/db/trips/trips";
import { reinstateTrip } from "@/db/trips/trips-minimum";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";

const ctx = fileScopedShopContext();

const checkViolation = { cause: expect.objectContaining({ code: "23514" }) };

async function departure() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((t) =>
    t.title.startsWith("Two-Tank Reef — Molasses"),
  );
  if (!trip) throw new Error("demo reef trip missing");
  return { db, shopId: shop.id, tripId: trip.id };
}

describe("a departure's cancellation time", () => {
  it("is refused missing on a cancelled departure", async () => {
    const { db, tripId } = await departure();
    await expect(
      db
        .update(tripsWithDeleted)
        .set({ status: "cancelled" })
        .where(eq(tripsWithDeleted.id, tripId)),
    ).rejects.toMatchObject(checkViolation);
  });

  it("is refused on a departure that still sails", async () => {
    const { db, tripId } = await departure();
    await expect(
      db
        .update(tripsWithDeleted)
        .set({ cancelledAt: nowDate() })
        .where(eq(tripsWithDeleted.id, tripId)),
    ).rejects.toMatchObject(checkViolation);
  });

  it("is stamped by the call-off and cleared by the reinstatement", async () => {
    const { db, shopId, tripId } = await departure();
    const cancelled = await setTripStatus(db, { shopId, tripId, status: "cancelled" });
    expect(cancelled?.cancelledAt).toBeInstanceOf(Date);
    const restored = await reinstateTrip(db, { shopId, tripId, actorPersonId: null });
    expect(restored.ok && restored.trip.cancelledAt).toBeNull();
  });
});

describe("the owed refunds on a called-off departure", () => {
  it("date from the call-off, and age from it", async () => {
    const { db, shopId, tripId } = await departure();
    const party = await createBookingParty(db, [
      { actor: "staff", shopId, tripId, fullName: "Ari Owed", email: "ari.owed@example.com" },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const bookingId = party.bookings[0]?.bookingId;
    if (!bookingId) throw new Error("booking missing");
    await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      amountCents: 9_000,
      currency: "usd",
      method: "cash",
    });
    const cancelled = await setTripStatus(db, { shopId, tripId, status: "cancelled" });
    const calledOffAt = cancelled?.cancelledAt;
    if (!calledOffAt) throw new Error("call-off missing its time");
    const owed = async (olderThan: Date) =>
      (await listUnfinished(db, shopId, "shop_cancellation_refund", { olderThan })).find(
        (row) => row.bookingId === bookingId,
      );
    expect(await owed(calledOffAt)).toBeUndefined();
    const aged = await owed(new Date(calledOffAt.getTime() + 1));
    expect(aged && new Date(aged.since).getTime()).toBe(calledOffAt.getTime());
  });
});
