import { and, eq, gte, isNotNull } from "drizzle-orm";
import { getTripManifest, recordCrewRollCall, recordRollCall } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import {
  boats,
  bookings,
  cards,
  includingRemoved,
  peopleWithRemoved,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatHeld } from "@/db/trips/trips-queries";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { anActiveStaffPerson } from "./active-staff";

/**
 * A manifest whose trip and boat capacity warnings can be read together.
 * The no-show and roll-call trails use their domain writers; only the stored
 * limits are lowered directly because editors refuse values below held seats.
 */
export async function seedManifestOverCapacityState(
  db: AppDb,
  shopId: string,
  now: Date,
): Promise<{ tripId: string } | null> {
  const staff = await anActiveStaffPerson(db, shopId);
  if (!staff) return null;

  const candidates = await db
    .select({ id: trips.id, boatId: trips.boatId, startsAt: trips.startsAt })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        isNotNull(trips.boatId),
        gte(trips.startsAt, now),
      ),
    )
    .orderBy(trips.startsAt);

  for (const candidate of candidates) {
    const manifest = await getTripManifest(db, shopId, candidate.id);
    if (!manifest || manifest.crew.length === 0) continue;
    const roster = await db
      .select({
        id: bookings.id,
        personId: bookings.personId,
        fullName: peopleWithRemoved.fullName,
      })
      .from(bookings)
      .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
      .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, candidate.id), seatHeld))
      .orderBy(peopleWithRemoved.fullName);
    if (roster.length < 2) continue;

    // Keep the example deterministic by releasing the first name-sorted seat.
    const firstSeat = roster[0];
    if (!firstSeat) continue;
    for (const seat of roster) {
      const issued = await issueWaiverRequest(db, { shopId, bookingId: seat.id });
      if (issued.ok) {
        await completeWaiver(db, issued.key, {
          signerName: seat.fullName,
          agreed: true,
          medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
        });
      }
    }
    const released = await markBookingNoShow(db, {
      shopId,
      bookingId: firstSeat.id,
      recordedByPersonId: staff.id,
      now: candidate.startsAt,
    });
    if (!released.ok) continue;

    let boardedPassengers = 0;
    for (const seat of roster) {
      const board = () =>
        recordRollCall(db, {
          shopId,
          tripId: candidate.id,
          bookingId: seat.id,
          recordedByPersonId: staff.id,
          status: "boarded",
          occurredAt: candidate.startsAt,
        });
      let result = await board();
      if (!result.ok && result.reason === "not_ready") {
        // Nadia is intentionally uncarded in the demo. Verify her through the
        // normal certification row before retrying the boarding writer.
        await db.insert(cards).values({
          kind: "level",
          shopId,
          personId: seat.personId,
          agency: "padi" as const,
          level: "open_water" as const,
          identifier: "DEMO-MANIFEST-CAPACITY",
          status: "verified" as const,
          reviewedByPersonId: staff.id,
          reviewedAt: now,
        });
        result = await board();
      }
      if (result.ok) boardedPassengers += 1;
    }

    let boardedCrew = 0;
    for (const member of manifest.crew) {
      const result = await recordCrewRollCall(db, {
        shopId,
        tripId: candidate.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        occurredAt: candidate.startsAt,
      });
      if (result.ok) boardedCrew += 1;
    }
    if (boardedPassengers < 2 || boardedCrew === 0 || !candidate.boatId) continue;

    // The test seed places the old/overfull state that the warnings report.
    await db
      .update(tripsWithDeleted)
      .set({ capacity: boardedPassengers - 1 })
      .where(and(eq(tripsWithDeleted.id, candidate.id), eq(tripsWithDeleted.shopId, shopId)));
    await db
      .update(boats)
      .set({ capacity: boardedPassengers + boardedCrew - 1 })
      .where(and(eq(boats.id, candidate.boatId), eq(boats.shopId, shopId)));
    return { tripId: candidate.id };
  }
  return null;
}
