import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rollCallEventsBothSubjects, tripRequirements } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { recordRollCall } from "./manifests";

const ctx = fileScopedShopContext();

describe("a readiness read that throws at the dock", () => {
  it("still refuses the dock count when the read throws, rather than boarding unchecked", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const trip = trips.find((candidate) => candidate.title.startsWith("Two-Tank Reef"));
    if (!trip) throw new Error("reef trip missing");
    const roster = await getTripRoster(db, shop.id, trip.id);
    const [staff] = await listStaff(db, shop.id);
    const booking = roster[0]?.booking;
    if (!booking || !staff) throw new Error("fixture missing a booking or a staffer");
    await db.execute(sql`alter table ${tripRequirements} rename to trip_requirements_missing`);
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId: booking.id,
        recordedByPersonId: staff.person.id,
        status: "boarded",
      }),
    ).rejects.toThrow(/"trip_requirements"/);
    expect(
      await db
        .select({ id: rollCallEventsBothSubjects.id })
        .from(rollCallEventsBothSubjects)
        .where(eq(rollCallEventsBothSubjects.bookingId, booking.id)),
    ).toEqual([]);
  });
});
