import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { tripsWithDeleted } from "@/db/schema";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { claimPartySeat, issuePartySeatClaims } from "./store";

const SEAT = "bookings_trip_person_unique";
const OTHER = "bookings_shop_id_id_unique";

describe("claimPartySeat and the indexes on bookings", () => {
  it("words only the one-seat-per-person index", async () => {
    const { db, shop } = await seededShopContext();
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.title, "Two-Tank Reef — Christ of the Abyss"))
      .limit(1);
    if (!trip) throw new Error("seeded trip missing");
    const party = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Orla Organizer",
        email: "orla@example.com",
      },
      { actor: "public", shopId: shop.id, tripId: trip.id, fullName: "Milo Member" },
    ]);
    if (!party.ok) throw new Error(`party booking failed: ${party.reason}`);
    const [lead, member] = party.bookings;
    if (!lead || !member) throw new Error("party booking incomplete");
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    const token = seats.find((seat) => seat.bookingId === member.bookingId)?.claim?.token;
    if (!token) throw new Error("expected a claim link");
    const claim = () =>
      claimPartySeat(db, { token, fullName: "Milo Member", email: "milo@example.com" });
    await expect(whileViolating(db, "bookings", OTHER, claim)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
    expect(await whileViolating(db, "bookings", SEAT, claim)).toEqual({
      ok: false,
      reason: "already_booked",
    });
  });
});
