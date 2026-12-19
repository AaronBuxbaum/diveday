import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { crewSubject } from "@/db/boarding/roll-call-subject";
import { crewMarks, seatMarks, tripAssignments } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

async function oneMarkOfEachKind() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((trip) => trip.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [seat] = await getTripRoster(db, shop.id, reef.id);
  const [staff] = await listStaff(db, shop.id);
  if (!seat || !staff) throw new Error("demo reef trip needs a diver and a staffer");
  await db
    .insert(tripAssignments)
    .values({ shopId: shop.id, tripId: reef.id, personId: staff.person.id })
    .onConflictDoNothing();
  const at = new Date("2026-07-21T13:30:00.000Z");
  const base = {
    shopId: shop.id,
    tripId: reef.id,
    recordedByPersonId: staff.person.id,
    checkpoint: "departure" as const,
    status: "boarded" as const,
    occurredAt: at,
    createdAt: at,
  };
  const [seatMark] = await seedRollCallEvidence(db, {
    ...base,
    subjectKind: "seat",
    bookingId: seat.booking.id,
  });
  const [crewMark] = await seedRollCallEvidence(db, { ...base, ...crewSubject(staff.person.id) });
  if (!seatMark || !crewMark) throw new Error("roll-call evidence insert failed");
  return { tripId: reef.id, seatMarkId: seatMark.id, crewMarkId: crewMark.id };
}

describe("the seat and crew mark views", () => {
  it("never show a crew mark among the seats, nor a seat mark among the crew", async () => {
    const { tripId, seatMarkId, crewMarkId } = await oneMarkOfEachKind();

    const seats = await ctx.db.select().from(seatMarks).where(eq(seatMarks.tripId, tripId));
    const crew = await ctx.db.select().from(crewMarks).where(eq(crewMarks.tripId, tripId));

    expect(seats.map((mark) => mark.id)).toContain(seatMarkId);
    expect(seats.map((mark) => mark.id)).not.toContain(crewMarkId);
    expect(seats.every((mark) => mark.subjectKind === "seat" && mark.bookingId)).toBe(true);
    expect(crew.map((mark) => mark.id)).toContain(crewMarkId);
    expect(crew.map((mark) => mark.id)).not.toContain(seatMarkId);
    expect(crew.every((mark) => mark.subjectKind === "crew" && mark.crewPersonId)).toBe(true);
  });
});
