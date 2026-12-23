import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asInteger } from "@/db/platform/sql-values";
import { bookings, tripRequirements, trips, waiverRecords, waiverTemplates } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { isHeldToMedical } from "@/lib/bookings/participant-types";
import { nowDate } from "@/lib/time/clock";
import {
  effectiveReleaseForRiderSeat,
  effectiveWaiverForBooking,
  waiverClockInstant,
} from "@/lib/waivers/waivers";
import { WAIVER_STATE_COLUMNS } from "./waiver-record-columns";
import { listSignedWaiversByPerson } from "./waivers-audit";

/**
 * **Is a release owed to the diver who just joined?** Readiness's
 * `waiver_not_sent` / `waiver_lapsed` / `waiver_runs_out` for one seat, asked
 * of that seat alone in at most two statements rather than through the whole
 * roster's readiness read, so the Book tap can open the lead's release before
 * its redirect. It decides through the rules readiness uses
 * (`effectiveWaiverForBooking`, `effectiveReleaseForRiderSeat`, the waiver
 * clock), so the two cannot disagree: owed when the departure asks for a
 * release and nothing the diver signed or was sent stands for it.
 *
 * A held seat is owed nothing yet: its link would open on a record that may
 * be somebody else's, and confirming the seat sends it.
 */
export async function joinWaiverOwed(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date = nowDate(),
): Promise<boolean> {
  const [seat] = await db
    .select({
      personId: bookings.personId,
      participantType: bookings.participantType,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      requiresWaiver: tripRequirements.requiresWaiver,
      own: WAIVER_STATE_COLUMNS,
      currentGeneration: sql`(
        select ${waiverTemplates.materialGeneration} from ${waiverTemplates}
        where ${and(eq(waiverTemplates.shopId, shopId), isNull(waiverTemplates.deletedAt))}
        order by ${desc(waiverTemplates.version)} limit 1
      )`
        .mapWith(asInteger)
        .nullable(),
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .leftJoin(
      tripRequirements,
      and(eq(tripRequirements.tripId, trips.id), eq(tripRequirements.shopId, shopId)),
    )
    .leftJoin(
      waiverRecords,
      and(eq(waiverRecords.bookingId, bookings.id), isNull(waiverRecords.supersededAt)),
    )
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
    // mutation-ok: only the first row is destructured, so a wider limit reads the same seat
    .limit(1);
  if (!seat?.requiresWaiver || seat.identityUnconfirmedAt) return false;

  const signed = await listSignedWaiversByPerson(db, shopId, [seat.personId]);
  const effective = (
    isHeldToMedical(seat.participantType) ? effectiveWaiverForBooking : effectiveReleaseForRiderSeat
  )({
    bookingWaiver: seat.own,
    personSignedWaivers: signed.get(seat.personId) ?? [],
    currentTemplateVersion: seat.currentGeneration,
    now: waiverClockInstant({ now, startsAt: seat.startsAt, endsAt: seat.endsAt }),
  });
  return effective === null;
}
