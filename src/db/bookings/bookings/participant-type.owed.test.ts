import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking, setBookingParticipantType } from "@/db/bookings/bookings";
import { setBookingPayment } from "@/db/money/payments";
import { activityEventsAllAudiences, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

async function riderOn(prices: { riderPriceCents: number | null; snorkelerPriceCents: number }) {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((row) =>
    row.title.startsWith("Two-Tank Reef — Benwood"),
  );
  const [staff] = await listStaff(db, shop.id);
  if (!trip || !staff) throw new Error("demo Benwood trip or staff missing");
  await db
    .update(tripsWithDeleted)
    .set({ capacity: 8, ...prices })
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
  const change = (to: "rider" | "snorkeler") =>
    setBookingParticipantType(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rider.bookingId,
      to,
      actorPersonId: staff.person.id,
    });
  const pay = () =>
    setBookingPayment(db, {
      shopId: shop.id,
      bookingId: rider.bookingId,
      status: "paid",
      amountCents: 3_000,
      currency: "usd",
    });
  const owedLines = async () =>
    (
      await db
        .select()
        .from(activityEventsAllAudiences)
        .where(
          and(
            eq(activityEventsAllAudiences.tripId, trip.id),
            eq(activityEventsAllAudiences.code, "desk_balance_owed"),
          ),
        )
    ).length;
  return { change, pay, owedLines };
}

describe("setBookingParticipantType says what a paid seat owes", () => {
  it("says the rise on a paid seat, once, and nothing when it falls", async () => {
    const { change, pay, owedLines } = await riderOn({
      riderPriceCents: 2_500,
      snorkelerPriceCents: 4_500,
    });
    await pay();
    expect(await change("snorkeler")).toMatchObject({ ok: true, owedCents: 2_000 });
    expect(await owedLines()).toBe(1);
    expect(await change("rider")).toMatchObject({ ok: true, owedCents: 0 });
    expect(await owedLines()).toBe(1);
  });

  it("owes nothing on an unpaid seat whose type costs more", async () => {
    const { change, owedLines } = await riderOn({
      riderPriceCents: 2_500,
      snorkelerPriceCents: 4_500,
    });
    expect(await change("snorkeler")).toMatchObject({ ok: true, owedCents: 0 });
    expect(await owedLines()).toBe(0);
  });

  it("never says a paid seat with no stated price owes the whole new fare", async () => {
    const { change, pay, owedLines } = await riderOn({
      riderPriceCents: null,
      snorkelerPriceCents: 3_000,
    });
    await pay();
    expect(await change("snorkeler")).toMatchObject({ ok: true, changed: true, owedCents: null });
    expect(await owedLines()).toBe(0);
  });
});
