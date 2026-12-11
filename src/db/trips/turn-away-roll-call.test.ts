import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import { bookings, rollCallEventsBothSubjects } from "@/db/schema";
import { turnBookingAway } from "@/features/boarding/turn-away";
import { HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { getTripRoster, listStaff } from "./trips";
import { upcomingTripsWithCounts } from "./trips-queries.test-support";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

/**
 * **The rail's reclaim meets the event's readiness record**: a
 * diver the desk turned away for an unsigned waiver who is counted after a
 * dive is on the boat, so the count stands and the seat comes back, and the
 * event keeps that they were counted aboard while blocked.
 */
describe("an after-dive count of a turned-away diver", () => {
  it("reclaims the seat and keeps the blocker on the event", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
      (candidate) => candidate.title === "Two-Tank Reef — Molasses & French",
    );
    if (!trip) throw new Error("seeded reef trip missing");
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("seeded staff missing");
    const [seat] = await getTripRoster(db, shop.id, trip.id);
    if (!seat) throw new Error("seeded booking missing");
    const bookingId = seat.booking.id;
    const staffId = staff.person.id;
    await turnBookingAway(db, {
      shopId: shop.id,
      bookingId,
      reason: "waiver",
      recordedByPersonId: staffId,
      now: new Date(trip.startsAt.getTime() - HOUR_MS),
    });

    expect(
      await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId,
        recordedByPersonId: staffId,
        status: "boarded",
        checkpoint: "after_dive_1",
      }),
    ).toMatchObject({ ok: true });

    const [row] = await db
      .select({ status: bookings.status, reason: bookings.turnedAwayReason })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    expect(row).toEqual({ status: "booked", reason: null });
    const [event] = await db
      .select({ status: rollCallEventsBothSubjects.readinessStatus })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.bookingId, bookingId),
          eq(rollCallEventsBothSubjects.checkpoint, "after_dive_1"),
        ),
      );
    expect(event?.status).toBe("blocked");
  });
});
