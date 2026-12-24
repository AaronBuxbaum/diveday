import { describe, expect, it } from "vitest";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { bookVisitor } from "../bookings.test-support";
import { createBooking, splitBookingIdentity } from "./index";

const EMAIL = "people_shop_email_unique";
const OTHER = "people_shop_id_id_unique";

describe("splitBookingIdentity and the indexes on people", () => {
  it("words only a taken address", async () => {
    const { db, shop } = await seededShopContext();
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const open = trips.find((trip) => trip.title === "Two-Tank Reef — Christ of the Abyss");
    const night = trips.find((trip) => trip.title.startsWith("Night Dive"));
    const [staffer] = await listStaff(db, shop.id);
    if (!open || !night || !staffer) throw new Error("seeded fixture missing");
    const first = await bookVisitor(db, shop.id, open.id);
    if (!first.ok) throw new Error("setup booking failed");
    const held = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      personId: first.personId,
      fromNameMatch: { typedName: "Ben Quinn" },
    });
    if (!held.ok) throw new Error("held-seat booking failed");
    const split = () =>
      splitBookingIdentity(db, {
        shopId: shop.id,
        bookingId: held.bookingId,
        actorPersonId: staffer.person.id,
        fullName: "Ben Quinn",
        email: "ben.quinn@example.com",
        adultAttested: true,
      });
    await expect(whileViolating(db, "people", OTHER, split)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
    expect(await whileViolating(db, "people", EMAIL, split)).toEqual({
      ok: false,
      reason: "email_in_use",
    });
  });
});
