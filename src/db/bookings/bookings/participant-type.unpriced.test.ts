import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking, setBookingParticipantType } from "@/db/bookings/bookings";
import { setBookingPayment } from "@/db/money/payments";
import { activityEventsAllAudiences, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

async function paidRiderOnUnpricedSeat() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((row) =>
    row.title.startsWith("Two-Tank Reef — Benwood"),
  );
  const [staff] = await listStaff(db, shop.id);
  if (!trip || !staff) throw new Error("demo Benwood trip or staff missing");
  await db
    .update(tripsWithDeleted)
    .set({ capacity: 8, riderPriceCents: null, snorkelerPriceCents: 3_000 })
    .where(eq(tripsWithDeleted.id, trip.id));
  const rider = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    participantType: "rider",
    fullName: "Ines Lowe",
    email: "ines-lowe@example.com",
  });
  if (!rider.ok) throw new Error(`rider not seated: ${rider.reason}`);
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId: rider.bookingId,
    status: "paid",
    amountCents: 3_000,
    currency: "usd",
  });
  return { db, shop, trip, staff: staff.person, bookingId: rider.bookingId };
}

describe("setBookingParticipantType on a seat whose old type has no stated price", () => {
  it("never says a paid seat owes the whole new fare, and writes no balance-owed line", async () => {
    const { db, shop, trip, staff, bookingId } = await paidRiderOnUnpricedSeat();

    expect(
      await setBookingParticipantType(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId,
        to: "snorkeler",
        actorPersonId: staff.id,
      }),
    ).toMatchObject({ ok: true, changed: true, owedCents: null });
    const owed = await db
      .select()
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.tripId, trip.id),
          eq(activityEventsAllAudiences.code, "desk_balance_owed"),
        ),
      );
    expect(owed).toHaveLength(0);
  });
});
