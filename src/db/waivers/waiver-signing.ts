import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { enrollmentMinorDeclaredSeats, peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { DbExecutor } from "@/db/client";
import { bookings, people, trips } from "@/db/schema";
import { liveTrip } from "@/db/trips/trips-live";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { nowDate } from "@/lib/time/clock";

/**
 * The three reads the waiver signing page (`src/app/(token)/waivers/[token]`) makes
 * beyond the waiver record itself. Each is keyed by an id the bearer token has
 * already resolved — the token's own booking or person — so none of them
 * widens what the link discloses. Each also takes the record's shop and
 * filters on it, so an id that somehow named another shop's row reads as
 * nothing rather than leaking across tenants.
 */

/**
 * Whether the booker marked the release's diver "Under 18"
 * (`bookings.minor_declared_at`): on the release's own seat, or, for a
 * release with no seat (which covers every seat the diver holds once signed,
 * issue #4019), on a seat of theirs still ahead (`peopleMinorDeclared`, issue
 * #2553: a dive already over says nothing about the person today). A training-mark
 * enrollment declared Under 18 speaks for the seat that carries the mark too (issue #4103).
 * The guardian rule reads it only where no date of birth is on file
 * (`guardianSignatureRequired`), so the signing page, `completeWaiver` and
 * Copy link ask the same question.
 */
export async function seatMinorDeclared(
  db: DbExecutor,
  record: { shopId: string; personId: string; bookingId: string | null },
  now: Date = nowDate(),
): Promise<boolean> {
  if (record.bookingId) {
    const [row] = await db
      .select({
        bookingId: bookings.id,
        personId: bookings.personId,
        participantType: bookings.participantType,
        minorDeclaredAt: bookings.minorDeclaredAt,
        trainingEnrollmentBookingId: bookings.trainingEnrollmentBookingId,
        tripCourseId: trips.courseId,
        tripStartsAt: trips.startsAt,
      })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(and(eq(bookings.id, record.bookingId), eq(bookings.shopId, record.shopId)))
      .limit(1);
    if (!row) return false;
    if (row.minorDeclaredAt) return true;
    // The charter seat of a training dive asks the guardian the way its course seat does, as
    // readiness reads it (issue #4103).
    if ((await enrollmentMinorDeclaredSeats(db, record.shopId, [row])).has(row.bookingId)) {
      return true;
    }
    // A seat nobody marked still belongs to a child another seat marked: fall
    // through to the person's seats still ahead, as readiness does.
  }
  const declared = await peopleMinorDeclared(db, {
    shopId: record.shopId,
    personIds: [record.personId],
    now,
  });
  return declared.has(record.personId);
}

/**
 * Whether any seat of the person was declared Under 18 with an address the
 * party's lead typed that the member never claimed (`seatAddressIsLeadTyped`,
 * issue #4003), whatever became of the seat or its departure: the contact on file
 * may still be that typed one, which cannot prove a guardian (issue #4019).
 * Read only for a minor, so counting old seats fails closed.
 */
export async function personContactLeadTyped(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.personId, personId),
        isNotNull(bookings.contactTypedByLeadAt),
        isNull(bookings.claimedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** The departure a booking sits on, or null when the booking is gone. */
export async function getBookingTripId(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.id, bookingId),
        eq(bookings.shopId, shopId),
        seatNotCancelled,
        eq(trips.shopId, shopId),
        ne(trips.status, "cancelled"),
        liveTrip(),
      ),
    )
    .limit(1);
  return row?.tripId ?? null;
}

/**
 * The name a release has to be signed under, and what the guardian rule reads:
 * the date of birth on file and the booker's "Under 18" (`seatMinorDeclared`).
 */
export async function getWaiverSignerOnFile(
  db: DbExecutor,
  record: { shopId: string; personId: string; bookingId: string | null },
): Promise<{ fullName: string; dateOfBirth: string | null; minorDeclared: boolean } | undefined> {
  const [row] = await db
    .select({ fullName: people.fullName, dateOfBirth: people.dateOfBirth })
    .from(people)
    // diveday:allow-deleted-people: the signer of a release already issued.
    .where(and(eq(people.id, record.personId), eq(people.shopId, record.shopId)))
    .limit(1);
  if (!row) return undefined;
  const minorDeclared = await seatMinorDeclared(db, record);
  return { ...row, minorDeclared };
}

/** The trip a booking's waiver is for, named on the page so the diver can check it. */
export async function getWaiverTripHeader(db: DbExecutor, shopId: string, bookingId: string) {
  const [row] = await db
    .select({ title: trips.title, startsAt: trips.startsAt, endsAt: trips.endsAt })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.id, bookingId),
        eq(bookings.shopId, shopId),
        seatNotCancelled,
        eq(trips.shopId, shopId),
        ne(trips.status, "cancelled"),
        liveTrip(),
      ),
    )
    .limit(1);
  return row ?? null;
}
