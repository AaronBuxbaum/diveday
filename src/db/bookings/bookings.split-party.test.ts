import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { createBookingParty, splitBookingIdentity } from "./bookings";

const ctx = fileScopedShopContext();

it.each([
  { life: "a reopened lead", seatReopenedAt: nowDate(), keeps: false },
  { life: "a lead who booked them", seatReopenedAt: null, keeps: true },
])(
  "splitting off $life leaves the companions theirs: $keeps",
  async ({ seatReopenedAt, keeps }) => {
    const { db, shop } = ctx;
    const startsAt = new Date(nowDate().getTime() + 480 * HOUR_MS);
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Party",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      capacity: 6,
      plannedDives: 1,
    });
    if (!trip) throw new Error("createTrip refused");
    const seat = { actor: "public", shopId: shop.id, tripId: trip.id } as const;
    const party = await createBookingParty(db, [
      { ...seat, fullName: "Ines Flyhome", email: "ines-split-party@example.com" },
      { ...seat, fullName: "Leo Flyhome" },
    ]);
    if (!party.ok) throw new Error("party refused");
    const [lead, companion] = party.bookings;
    if (!lead || !companion) throw new Error("party is short");
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Tom Marsh", seatReopenedAt })
      .where(eq(bookings.id, lead.bookingId));
    const [staffer] = await listStaff(db, shop.id);
    if (!staffer) throw new Error("no staff");

    expect(
      await splitBookingIdentity(db, {
        shopId: shop.id,
        bookingId: lead.bookingId,
        actorPersonId: staffer.person.id,
        fullName: "Tom Marsh",
        adultAttested: true,
      }),
    ).toMatchObject({ ok: true });

    const [row] = await db
      .select({ lead: bookings.partyLeadBookingId })
      .from(bookings)
      .where(eq(bookings.id, companion.bookingId));
    expect(row).toEqual({ lead: keeps ? lead.bookingId : null });
  },
);
