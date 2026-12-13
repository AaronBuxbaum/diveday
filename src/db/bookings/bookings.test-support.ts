import type { AppDb } from "@/db/client";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { fileScopedShopContext } from "@/test/db";
import { createBooking } from "./bookings";

export function seededContextFor(ctx: ReturnType<typeof fileScopedShopContext>) {
  return async function seededContext() {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
    const fullTrip = trips.find((t) => t.title === "Wreck Trip — Spiegel Grove");
    if (!open || !fullTrip) throw new Error("expected seeded trips missing");
    return { db, shop, open, fullTrip };
  };
}

export const visitor = {
  fullName: "Nora Quinn",
  email: "nora@example.com",
  phone: "+1-305-555-0199",
};

export async function bookVisitor(db: AppDb, shopId: string, tripId: string) {
  return createBooking(db, { actor: "staff", shopId, tripId, ...visitor });
}
