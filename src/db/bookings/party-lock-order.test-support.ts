import type { AppDb } from "@/db/client";
import { createTrip } from "@/db/trips/trips";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { createBookingParty } from "./bookings";

export async function twoBoats() {
  const { db, shop } = await seededShopContext();
  const boat = async (title: string) => {
    const startsAt = new Date(nowMs() + 72 * HOUR_MS);
    const trip = await createTrip(db, {
      shopId: shop.id,
      title,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      capacity: 6,
    });
    if (!trip) throw new Error("trip not created");
    return trip;
  };
  const reef = await boat("Lock reef");
  const wreck = await boat("Lock wreck");
  return { db, shopId: shop.id, reef, wreck };
}

export async function partyOn(db: AppDb, shopId: string, tripId: string) {
  const booked = await createBookingParty(
    db,
    ["Lock Lead", "Lock Member"].map((fullName) => ({
      actor: "public" as const,
      shopId,
      tripId,
      fullName,
    })),
  );
  if (!booked.ok) throw new Error(`party refused: ${booked.reason}`);
  const [lead, member] = booked.bookings;
  if (!lead || !member) throw new Error("party of two expected");
  return { lead: lead.bookingId, member: member.bookingId };
}

export const seatLocks = (statements: readonly string[]) =>
  statements.filter((sql) => / from "bookings"/.test(sql) && / for (no key )?update/.test(sql));
export const WHOLE_PARTY =
  /"party_lead_booking_id" = \$\d.*order by "bookings"\."id" asc for update/;
