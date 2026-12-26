import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { twoBoats } from "@/db/bookings/party-lock-order.test-support";
import { bookings } from "@/db/schema";
import { withRacingStatement } from "@/test/racing-statement";
import { addPartySeat, createBookingParty } from "./create";

describe("adding a seat beside a lead who is moving", () => {
  it("refuses a seat added to a lead who was moved while it waited", async () => {
    const { db, shopId, reef, wreck } = await twoBoats();
    const booked = await createBookingParty(db, [
      { actor: "public", shopId, tripId: reef.id, fullName: "Lone Diver" },
    ]);
    if (!booked.ok) throw new Error("seat refused");
    const bookingId = booked.bookings[0]?.bookingId ?? "";
    const movedFirst = withRacingStatement(db, /from "trips".*for no key update/, (executor) =>
      executor.update(bookings).set({ tripId: wreck.id }).where(eq(bookings.id, bookingId)),
    );
    expect(
      await addPartySeat(movedFirst, { shopId, leadBookingId: bookingId, seatName: "friend" }),
    ).toEqual({ ok: false, reason: "lead_unavailable" });
    const seats = await db
      .select()
      .from(bookings)
      .where(eq(bookings.partyLeadBookingId, bookingId));
    expect(seats).toEqual([]);
  });
});
