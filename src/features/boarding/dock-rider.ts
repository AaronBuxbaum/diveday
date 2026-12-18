import { and, eq, sql } from "drizzle-orm";
import { getBookingReadiness } from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { bookings, includingRemoved, peopleWithRemoved } from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import {
  type SeatDiverRefusal,
  type SeatDiverWaiver,
  seatDiver,
} from "@/features/bookings/seat-diver";
import { latestTripStage } from "@/features/trips/trip-stages";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness";
import { isPlausibleDateOfBirth } from "@/lib/people/age";
import { isValidCalendarDate } from "@/lib/time/calendar-date";

/**
 * A rider the crew adds at the boat: never a diver (a diver goes through the desk), and seated through
 * `seatDiver` so every capacity and departure refusal applies under the trip-row lock. `departed` and
 * `already_aboard` are read before the transaction: a crew convenience, not a gate. A seat is not
 * boarding: `owes` says what readiness still needs.
 */

export type DockRiderInput = {
  shopId: string;
  tripId: string;
  actorPersonId: string;
  fullName: string;
  phone?: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  dateOfBirth?: string;
  /** Riding along, or snorkeling. Never a diver: a diver goes through the desk. */
  participantType?: "rider" | "snorkeler";
};

export type DockRiderRefusal = SeatDiverRefusal | "departed" | "already_aboard" | "invalid";

/** What the rider still owes before the rail will take them. */
export type DockRiderOwes = "release" | "payment" | "other";

export type DockRiderResult =
  | {
      ok: true;
      bookingId: string;
      personId: string;
      waiver: SeatDiverWaiver;
      waiverPath?: string;
      owes: DockRiderOwes[];
    }
  | { ok: false; reason: DockRiderRefusal };

export async function addDockRider(db: AppDb, input: DockRiderInput): Promise<DockRiderResult> {
  const fullName = input.fullName.trim();
  const dateOfBirth = input.dateOfBirth?.trim() || undefined;
  if (dateOfBirth && !(isValidCalendarDate(dateOfBirth) && isPlausibleDateOfBirth(dateOfBirth))) {
    return { ok: false, reason: "invalid" };
  }

  const stage = await latestTripStage(db, input.shopId, input.tripId);
  if (stage && stage.stage !== "boarding") return { ok: false, reason: "departed" };

  const [namesake] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        seatNotCancelled,
        sql`lower(trim(${peopleWithRemoved.fullName})) = lower(${fullName})`,
      ),
    )
    .limit(1);
  if (namesake) return { ok: false, reason: "already_aboard" };

  const seated = await seatDiver(db, {
    shopId: input.shopId,
    tripId: input.tripId,
    actorPersonId: input.actorPersonId,
    // No email ever, so a rider always gets a fresh person row and the contact below lands on nobody else.
    diver: {
      fullName,
      phone: input.phone?.trim() || undefined,
      freshPerson: {
        emergencyContactName: input.emergencyContactName.trim(),
        emergencyContactPhone: input.emergencyContactPhone.trim(),
        dateOfBirth,
      },
    },
    entry: "dock",
    refusals: "specific",
    participantType: input.participantType ?? "rider",
  });
  if (!seated.ok) return { ok: false, reason: seated.reason };

  const readiness = await getBookingReadiness(db, input.shopId, seated.bookingId);
  const owes = new Set<DockRiderOwes>();
  for (const blocker of readiness?.blockers ?? []) {
    const category = READINESS_BLOCKERS[blocker.code].category;
    owes.add(category === "waiver" ? "release" : category === "payment" ? "payment" : "other");
  }

  return {
    ok: true,
    bookingId: seated.bookingId,
    personId: seated.personId,
    waiver: seated.waiver,
    waiverPath: seated.waiverPath,
    owes: (["release", "payment", "other"] as const).filter((kind) => owes.has(kind)),
  };
}
