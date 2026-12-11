import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { tripAssignments, tripRequirements, tripsWithDeleted } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { createTrip } from "@/db/trips/trips";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { manifestPhysicalCounts } from "@/lib/boarding/manifests";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { getTripManifests, recordRollCall } from ".";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

const ctx = fileScopedShopContext();
const MINUTE = 60_000;

async function boatThatLeft(label: string) {
  const { db, shop } = ctx;
  const startsAt = new Date(nowMs() + 48 * 60 * MINUTE);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: `Review ${label}`,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * MINUTE),
    capacity: 4,
  });
  if (!trip) throw new Error("trip not created");
  await db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: null, requiresWaiver: false, requiresPayment: false })
    .where(eq(tripRequirements.tripId, trip.id));
  const seated = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: `Review guest ${label}`,
    email: `review.${label}@example.com`,
  });
  if (!seated.ok) throw new Error("guest not seated");
  const departed = new Date(nowMs() - 10 * MINUTE);
  await db
    .update(tripsWithDeleted)
    .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 4 * 60 * MINUTE) })
    .where(eq(tripsWithDeleted.id, trip.id));
  const crewId = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await db.insert(tripAssignments).values({ tripId: trip.id, personId: crewId });
  const recorderId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  return { shopId: shop.id, tripId: trip.id, bookingId: seated.bookingId, crewId, recorderId };
}

describe("dock review: what the roll-call model's oracle lets slide", () => {
  it("a guest the desk wrote off as a no-show who walks up the gangway is counted aboard", async () => {
    const boat = await boatThatLeft("late-walkup");
    const noShow = await markBookingNoShow(ctx.db, {
      shopId: boat.shopId,
      bookingId: boat.bookingId,
      recordedByPersonId: boat.recorderId,
    });
    expect(noShow.ok).toBe(true);
    const boarded = await recordRollCall(ctx.db, {
      shopId: boat.shopId,
      tripId: boat.tripId,
      bookingId: boat.bookingId,
      recordedByPersonId: boat.recorderId,
      status: "boarded",
      checkpoint: "departure",
    });
    expect(boarded.ok).toBe(true);
    const manifests = await getTripManifests(ctx.db, boat.shopId, boat.tripId);
    const departure = manifests?.find((m) => m.checkpoint === "departure");
    if (!departure) throw new Error("no departure manifest");
    expect(manifestPhysicalCounts(departure).boarded).toBe(1);
  }, 60_000);

  it("the desk cannot write off a diver the crew recorded missing after the dive", async () => {
    const boat = await boatThatLeft("missing-after-dive");
    const at = new Date(nowMs() - 5 * MINUTE);
    await seedRollCallEvidence(ctx.db, [
      {
        shopId: boat.shopId,
        tripId: boat.tripId,
        bookingId: boat.bookingId,
        recordedByPersonId: boat.recorderId,
        status: "boarded" as const,
        checkpoint: "departure",
        source: "live" as const,
        occurredAt: at,
      },
      {
        shopId: boat.shopId,
        tripId: boat.tripId,
        subjectKind: "crew" as const,
        crewPersonId: boat.crewId,
        recordedByPersonId: boat.recorderId,
        status: "boarded" as const,
        checkpoint: "departure",
        source: "live" as const,
        occurredAt: at,
      },
    ]);
    const missing = await recordRollCall(ctx.db, {
      shopId: boat.shopId,
      tripId: boat.tripId,
      bookingId: boat.bookingId,
      recordedByPersonId: boat.recorderId,
      status: "not_boarded",
      checkpoint: "after_dive_1",
    });
    expect(missing.ok).toBe(true);
    const noShow = await markBookingNoShow(ctx.db, {
      shopId: boat.shopId,
      bookingId: boat.bookingId,
      recordedByPersonId: boat.recorderId,
    });
    expect(noShow.ok).toBe(false);
  }, 60_000);
});
