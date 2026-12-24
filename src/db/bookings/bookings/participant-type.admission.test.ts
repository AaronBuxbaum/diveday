import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { createBooking, setBookingParticipantType } from "@/db/bookings/bookings";
import { activityEvents, bookings, tripRequirements, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";

const ctx = fileScopedShopContext();

async function riderShortOfAdvanced(email: string) {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((row) =>
    row.title.startsWith("Two-Tank Reef — Benwood"),
  );
  const [staff] = await listStaff(db, shop.id);
  if (!trip || !staff) throw new Error("demo Benwood trip or staff missing");
  await db
    .update(tripsWithDeleted)
    .set({ capacity: 12, riderPriceCents: 3_000 })
    .where(eq(tripsWithDeleted.id, trip.id));
  await db
    .update(tripRequirements)
    .set({
      minimumCertificationLevel: "advanced_open_water",
      requiredSpecialties: [],
      requiresNitrox: false,
    })
    .where(and(eq(tripRequirements.tripId, trip.id), eq(tripRequirements.shopId, shop.id)));
  const rider = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    participantType: "rider",
    fullName: "Noor Vale",
    email,
  });
  if (!rider.ok) throw new Error(`rider not seated: ${rider.reason}`);
  const [seat] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, rider.bookingId));
  if (!seat) throw new Error("booking missing");
  await insertCard(
    db,
    { shopId: shop.id, personId: seat.personId },
    {
      reviewedAt: nowDate(),
      reviewedByPersonId: staff.person.id,
      kind: "level",
      agency: "padi",
      level: "open_water",
      identifier: `OW-${rider.bookingId.slice(0, 8)}`,
      status: "verified",
    },
  );
  const toDiver = () =>
    setBookingParticipantType(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rider.bookingId,
      to: "diver",
      actorPersonId: staff.person.id,
    });
  const unconfirmIdentity = () =>
    db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, rider.bookingId));
  return { toDiver, unconfirmIdentity };
}

describe("setBookingParticipantType asks the trip's card of a new diver", () => {
  it("refuses to make a diver of a rider whose own card falls short of the trip", async () => {
    const { toDiver } = await riderShortOfAdvanced("noor-vale-short@example.com");
    expect(await toDiver()).toMatchObject({ ok: false });
  });

  it("does not hold a rider whose identity is unconfirmed to someone else's card", async () => {
    const { toDiver, unconfirmIdentity } = await riderShortOfAdvanced(
      "noor-vale-unconfirmed@example.com",
    );
    await unconfirmIdentity();
    expect(await toDiver()).toMatchObject({ ok: true });
  });
});

describe("setBookingParticipantType clears only the card a non-diver stops being asked for", () => {
  it("records the certification blockers as cleared and leaves the waiver and payment", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((row) =>
      row.title.startsWith("Two-Tank Reef — Benwood"),
    );
    const [staff] = await listStaff(db, shop.id);
    if (!trip || !staff) throw new Error("demo Benwood trip or staff missing");
    await db
      .update(tripsWithDeleted)
      .set({ capacity: 12, snorkelerPriceCents: 3_000 })
      .where(eq(tripsWithDeleted.id, trip.id));
    const diver = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      participantType: "diver",
      fullName: "Tove Marsh",
      email: "tove-marsh-cleared@example.com",
    });
    if (!diver.ok) throw new Error(`diver not seated: ${diver.reason}`);
    await db
      .update(tripRequirements)
      .set({
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: [],
        requiresNitrox: false,
        requiresWaiver: true,
        requiresPayment: true,
      })
      .where(and(eq(tripRequirements.tripId, trip.id), eq(tripRequirements.shopId, shop.id)));
    const blockers = (await getBookingReadiness(db, shop.id, diver.bookingId))?.blockers ?? [];
    const certification = blockers
      .filter((blocker) => READINESS_BLOCKERS[blocker.code].category === "certification")
      .map((blocker) => blocker.code);
    expect(certification.length).toBeGreaterThan(0);
    expect(
      blockers.some((blocker) => READINESS_BLOCKERS[blocker.code].category !== "certification"),
    ).toBe(true);

    const changed = await setBookingParticipantType(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: diver.bookingId,
      to: "snorkeler",
      actorPersonId: staff.person.id,
    });
    expect(changed).toMatchObject({ ok: true });
    const [line] = await db
      .select({ params: activityEvents.params })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.bookingId, diver.bookingId),
          eq(activityEvents.code, "participant_type_changed"),
        ),
      );
    expect(line?.params).toMatchObject({ certCheck: "cleared", cleared: certification.join(",") });
  });
});
