import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { bookings } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { readyPageOf } from "@/test/ready-page-of";
import { getReadyPageHead } from "./ready-head";

const ctx = fileScopedShopContext();

async function seat() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("expected seeded open trip missing");
  const booked = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: open.id,
    fullName: "Hana Head",
    email: "hana-head@example.com",
    phone: "+1-305-555-0142",
  });
  if (!booked.ok) throw new Error("setup booking failed");
  return { db, shopId: shop.id, bookingId: booked.bookingId };
}

describe("getReadyPageHead", () => {
  it("answers the afterglow's slice exactly as the full loader does", async () => {
    const { db, shopId, bookingId } = await seat();
    const head = await getReadyPageHead(db, { shopId, bookingId });
    const full = await readyPageOf(db, bookingId);
    if (!head || !full) throw new Error("expected both reads to answer");
    expect(head.shop).toEqual({
      id: full.shop.id,
      defaultLocale: full.shop.defaultLocale,
      contactEmail: full.shop.contactEmail,
      contactPhone: full.shop.contactPhone,
    });
    expect(head.detail).toEqual({
      cancelled: full.kind === "cancelled",
      trip: { id: full.detail.trip.id, endsAt: full.detail.trip.endsAt },
      shop: { name: full.detail.shop.name, timezone: full.detail.shop.timezone },
    });
    expect(head.identityHeld).toBe(false);
    expect(head.turnedAway).toBe(false);
  });

  // A held seat must reach its own card, never the no-show one: the page reads it from here.
  it("says a held seat is held and a turned-away seat was turned away", async () => {
    const { db, shopId, bookingId } = await seat();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    expect((await getReadyPageHead(db, { shopId, bookingId }))?.identityHeld).toBe(true);
    await db
      .update(bookings)
      .set({ status: "no_show", turnedAwayAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    expect((await getReadyPageHead(db, { shopId, bookingId }))?.turnedAway).toBe(true);
  });

  it("answers nothing for another shop's id", async () => {
    const { db, bookingId } = await seat();
    expect(
      await getReadyPageHead(db, { shopId: "00000000-0000-0000-0000-000000000000", bookingId }),
    ).toBeNull();
  });
});
