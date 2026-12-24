import { and, eq, inArray, isNull, ne, notExists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getBookingsReadiness } from "@/db/boarding/readiness";
import { leadMayActForParty } from "@/db/bookings/held-party";
import type { AppDb } from "@/db/client";
import { bookings, people, type peopleWithRemoved, shops, waiverRecords } from "@/db/schema/index";
import { toEmailOrNull } from "@/lib/people/email";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";

/**
 * The seat's half of "may the lead sign as parent?":
 * - unclaimed, declared "Under 18", not held, still claimable;
 * - a person this booking made (`seatsWithTheirOwnPerson`): the lead never signs for a diver the shop already knows;
 * - a standing record, the seat's and the lead's;
 * - `guardianSignatureRequired` on the shop's day, as `/waivers/[token]` and `completeWaiver` read.
 */
function minorSeatSignable(
  booking: Pick<
    typeof bookings.$inferSelect,
    "claimedAt" | "minorDeclaredAt" | "identityUnconfirmedAt"
  >,
  person: Pick<
    typeof peopleWithRemoved.$inferSelect,
    "email" | "dateOfBirth" | "deletedAt" | "anonymizedAt"
  >,
  context: { leadEmail: string | null; timezone: string; now: Date; claimable: boolean },
): boolean {
  const ownEmail = toEmailOrNull(person.email);
  const leadEmail = toEmailOrNull(context.leadEmail);
  return (
    context.claimable &&
    booking.claimedAt === null &&
    booking.minorDeclaredAt !== null &&
    booking.identityUnconfirmedAt === null &&
    person.deletedAt === null &&
    person.anonymizedAt === null &&
    (ownEmail === null || ownEmail === leadEmail) &&
    guardianSignatureRequired(person.dateOfBirth, signingDate(context.now, context.timezone), true)
  );
}

export async function leadSigningContext(
  db: AppDb,
  shopId: string,
  leadBookingId: string,
): Promise<{ leadEmail: string | null; timezone: string } | null> {
  const [row] = await db
    .select({ email: people.email, timezone: shops.timezone })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), isNull(people.anonymizedAt)))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(leadMayActForParty(shopId, leadBookingId))
    .limit(1);
  return row ? { leadEmail: row.email, timezone: row.timezone } : null;
}

/** The seats whose person was stamped by that booking (`people.created_by_booking_id`), with no other booking and no release elsewhere. A walk-in or merged-in record has history or another stamp, so the lead never signs for them. */
async function seatsWithTheirOwnPerson(
  db: AppDb,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Set<string>> {
  if (bookingIds.length === 0) return new Set();
  const otherBooking = alias(bookings, "other_booking");
  const rows = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(
      people,
      and(
        eq(people.id, bookings.personId),
        eq(people.shopId, shopId),
        eq(people.createdByBookingId, bookings.id),
      ),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.id, [...bookingIds]),
        notExists(
          db
            .select({ id: otherBooking.id })
            .from(otherBooking)
            .where(
              and(
                eq(otherBooking.shopId, shopId),
                eq(otherBooking.personId, bookings.personId),
                ne(otherBooking.id, bookings.id),
              ),
            ),
        ),
        notExists(
          db
            .select({ id: waiverRecords.id })
            .from(waiverRecords)
            .where(
              and(
                eq(waiverRecords.shopId, shopId),
                eq(waiverRecords.personId, bookings.personId),
                or(isNull(waiverRecords.bookingId), ne(waiverRecords.bookingId, bookings.id)),
              ),
            ),
        ),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

const PARENT_SIGNABLE_BLOCKERS = new Set([
  "waiver_not_sent",
  "waiver_pending",
  "guardian_signature_missing",
]);

type MinorSeatDoor = "sign" | "send_link" | "physician";

/**
 * One answer per seat for the lead's panel, the claim page and `openMinorSeatWaiver`:
 * - `sign`: the parent's door is open and a release is owed;
 * - `physician`: the child's medical referred them, which a parent cannot answer;
 * - `send_link`: a release is owed but the door refuses;
 * - absent: nothing to say.
 */
export async function minorSeatDoors(
  db: AppDb,
  shopId: string,
  lead: { leadEmail: string | null; timezone: string } | null,
  seats: readonly {
    booking: Pick<
      typeof bookings.$inferSelect,
      "id" | "claimedAt" | "minorDeclaredAt" | "identityUnconfirmedAt"
    >;
    person: Pick<
      typeof peopleWithRemoved.$inferSelect,
      "email" | "dateOfBirth" | "deletedAt" | "anonymizedAt"
    >;
    claimable: boolean;
  }[],
  now: Date,
): Promise<Map<string, MinorSeatDoor>> {
  const minors = seats.filter(
    ({ booking, claimable }) =>
      claimable &&
      booking.claimedAt === null &&
      booking.minorDeclaredAt !== null &&
      booking.identityUnconfirmedAt === null,
  );
  const readiness = await getBookingsReadiness(
    db,
    shopId,
    minors.map(({ booking }) => booking.id),
  );
  const parentsDoor = await seatsWithTheirOwnPerson(
    db,
    shopId,
    minors.flatMap(({ booking, person, claimable }) =>
      lead !== null && minorSeatSignable(booking, person, { ...lead, now, claimable })
        ? [booking.id]
        : [],
    ),
  );
  const doors = new Map<string, MinorSeatDoor>();
  for (const { booking } of minors) {
    const codes = new Set<string>(
      readiness.get(booking.id)?.blockers.map((blocker) => blocker.code) ?? [],
    );
    const owed = [...PARENT_SIGNABLE_BLOCKERS].some((code) => codes.has(code));
    const mayAct = parentsDoor.has(booking.id);
    if (mayAct && owed) doors.set(booking.id, "sign");
    else if (mayAct && codes.has("medical_review")) doors.set(booking.id, "physician");
    else if (owed) doors.set(booking.id, "send_link");
  }
  return doors;
}
