import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import "@/test/fake-analytics";
import { createBooking } from "@/db/bookings/bookings";
import { boats } from "@/db/schema";
import { createTrip, setTripStatus } from "@/db/trips/trips";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { reinstateTripAction } from "./details-actions";

const ctx = fileScopedShopContext();

it("tells the desk how many seats keep a departure called off", async () => {
  const { db, shop } = ctx;
  await signInAsPerson(await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL));
  const boat = await createBoat(db, { shopId: shop.id, name: "Papers", capacity: 12 });
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Back on",
    startsAt: new Date("2031-01-11T13:00:00Z"),
    endsAt: new Date("2031-01-11T17:00:00Z"),
    capacity: 6,
    boatId: boat.id,
  });
  if (!trip) throw new Error("trip missing");
  for (const name of ["ana", "ben", "cleo"]) {
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: name,
      email: `${name}@example.com`,
    });
    if (!seat.ok) throw new Error(seat.reason);
  }
  await setTripStatus(db, { shopId: shop.id, tripId: trip.id, status: "cancelled" });
  await db.update(boats).set({ certifiedPassengers: 1 }).where(eq(boats.id, boat.id));

  const to = await redirectedTo(() => reinstateTripAction(trip.id, new FormData()));

  expect(to).toContain("notice=reinstate-over-certificate");
  expect(to).toContain("count=2");
});
