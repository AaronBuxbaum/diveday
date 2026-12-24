// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { issuePartySeatClaims } from "@/features/bookings/seat-claims/store";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  createBookingParty,
  expireGroupHolds,
  restoreBooking,
  selfCancelBooking,
} from "./bookings";

const ctx = fileScopedShopContext();
const HOUR = 3_600_000;

async function heldParty() {
  const { db, shop } = ctx;
  const now = nowDate();
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Group hold departure",
    capacity: 4,
    plannedDives: 1,
    startsAt: new Date(now.getTime() + 72 * HOUR),
    endsAt: new Date(now.getTime() + 76 * HOUR),
    priceCents: 10_000,
  });
  if (!trip) throw new Error("departure missing");
  const until = new Date(now.getTime() + 24 * HOUR);
  const outcome = await createBookingParty(
    db,
    [
      {
        actor: "public",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Group Organizer",
        email: `hold-organizer-${trip.id}@example.com`,
      },
      { actor: "public", shopId: shop.id, tripId: trip.id, fullName: "Group Companion" },
    ],
    { holdUntil: until },
  );
  if (!outcome.ok || !outcome.bookings[0] || !outcome.bookings[1]) throw new Error("party missing");
  return { db, shop, trip, until, lead: outcome.bookings[0], member: outcome.bookings[1] };
}

async function seat(bookingId: string) {
  const [row] = await ctx.db
    .select()
    .from(bookings)
    .where(and(eq(bookings.shopId, ctx.shop.id), eq(bookings.id, bookingId)));
  if (!row) throw new Error("seat missing");
  return row;
}

describe("a held seat staff put back on the boat", () => {
  it("is not taken off again by the hold its earlier life was under", async () => {
    const { db, shop, until, member } = await heldParty();
    expect(await selfCancelBooking(db, { shopId: shop.id, bookingId: member.bookingId })).toEqual({
      ok: true,
    });
    expect(await restoreBooking(db, shop.id, member.bookingId)).toBe("restored");
    expect(await expireGroupHolds(db, new Date(until.getTime() + HOUR))).toBe(1);
    const restored = await seat(member.bookingId);
    expect(restored.status).toBe("booked");
    expect(restored.groupHoldUntil).toBeNull();
  });

  it("no longer reads as an expired hold on the organizer's party list", async () => {
    const { db, shop, until, lead, member } = await heldParty();
    expect(await expireGroupHolds(db, until)).toBe(2);
    expect(await restoreBooking(db, shop.id, lead.bookingId)).toBe("restored");
    expect(await restoreBooking(db, shop.id, member.bookingId)).toBe("restored");
    const party = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      issueClaims: false,
    });
    expect(party).toEqual([
      expect.objectContaining({
        bookingId: member.bookingId,
        seatHeld: true,
        groupHoldExpired: false,
      }),
    ]);
  });

  it("has nowhere to go back to once the departure itself was deleted", async () => {
    const { db, shop, trip, member } = await heldParty();
    expect(await selfCancelBooking(db, { shopId: shop.id, bookingId: member.bookingId })).toEqual({
      ok: true,
    });
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(await restoreBooking(db, shop.id, member.bookingId)).toBe("not_found");
    expect((await seat(member.bookingId)).status).toBe("cancelled");
  });
});
