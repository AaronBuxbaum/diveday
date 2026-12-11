import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { revokeBookingCapabilities } from "@/db/bookings/booking-capabilities";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { createPerson } from "@/db/people/people";
import { storedPhone } from "@/db/people/person-phone";
import { recordDiverActivity, recordTripActivity } from "@/db/platform/operations";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
import {
  bookings,
  courses,
  gearReservations,
  includingDeleted,
  includingRemoved,
  lostItems,
  notificationSendQueue,
  people,
  peopleWithRemoved,
  trips,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import {
  type SendRescheduleNoticesOptions,
  sendMissedRescheduleNotice,
} from "@/db/trips/trip-rescheduled";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { clearWaiverDrafts } from "@/db/waivers/waiver-drafts";
import { WAIVER_STATE_COLUMNS } from "@/db/waivers/waiver-record-columns";
import {
  type HeldContactChoice,
  heldContactCarry,
  movingHeldContact,
} from "@/lib/bookings/held-seat";
import { isPlausibleDateOfBirth } from "@/lib/people/age";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import { settleConfirmedPackageCoverage } from "./packages";
import { bookingDiverName } from "./reads";

/**
 * Staff confirm a flagged booking really is the person it was attached to
 * (H-20260724-one-person-per-email): clears `identity_unconfirmed_at`, which drops the readiness blocker.
 * Shop-scoped and idempotent — a no-op on an already-clear or unknown booking
 * returns false so the caller can distinguish "confirmed" from "nothing to do".
 * The other answer, "not the same person", is {@link splitBookingIdentity}.
 *
 * **The actor is required because the trail is what makes this tap safe.**
 * What clearing the flag hands over is not small: the matched diver's current
 * signed release (`issueWaiverOnJoin` asks for no new one when the person
 * already holds a live signature, so the seat boards on somebody else's
 * paper), their certifications once readiness stops withholding them, and the
 * prepaid dives the seat is owed, which the tap itself now spends
 * (`settleConfirmedPackageCoverage`). The counter's trigram name prompt
 * raises the flag off a spelling, so the tap is a lighter-weight
 * diver merge. The role list stays open — a counter staffer who cannot clear the
 * flag they just raised is its own failure mode, and merge's owner/manager
 * boundary would strand a walk-in until a manager walked past — and
 * `src/lib/accounts/authz.ts` is explicit about what carries that weight instead: what
 * makes the most sensitive act in the product safe is the trail, not the role
 * list.
 *
 * Two lines, because the consequence lands in two places: one on the
 * departure, where the crew reads what happened to the roster that day, and one
 * on the *matched person's* record, which a trip-scoped row never reaches
 * (`pagedDiverActivity` joins on the booking, and `recordTripActivity` writes
 * none) and which is where a shop looks months later when a stranger's dives
 * are sitting under somebody else's name.
 */
export async function confirmBookingIdentity(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    actorPersonId: string;
    /**
     * Which emergency contact the confirmed record keeps, when the desk
     * recorded one on the held seat that differs from the record's own
     * (`HeldContactChoice`). Without it, a differing pair refuses the confirm.
     */
    heldContact?: HeldContactChoice;
  },
  notices: SendRescheduleNoticesOptions = {},
): Promise<boolean | "contact_differs"> {
  const booking = await db.transaction(async (tx) => {
    // **The held seat's contact is never dropped silently** (,
    // dive-domain review H3). Once the staffer says "Same person", the desk's
    // note of who to call is that person's: onto a record with no contact it
    // goes as it is; beside a different one, the staffer picks which stands.
    const [held] = await lockSeatRows(
      tx
        .select({
          personId: bookings.personId,
          heldName: bookings.heldEmergencyContactName,
          heldPhone: bookings.heldEmergencyContactPhone,
          recordName: peopleWithRemoved.emergencyContactName,
          recordPhone: peopleWithRemoved.emergencyContactPhone,
        })
        .from(bookings)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          and(
            eq(peopleWithRemoved.id, bookings.personId),
            eq(peopleWithRemoved.shopId, bookings.shopId),
          ),
        )
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            isNotNull(bookings.identityUnconfirmedAt),
          ),
        ),
    ).limit(1);
    if (!held) return null;
    const carry = heldContactCarry(held, input.heldContact);
    if (carry === "differs") return "contact_differs" as const;
    const [row] = await tx
      .update(bookings)
      .set({
        identityUnconfirmedAt: null,
        identityBookedAs: null,
        heldEmergencyContactName: null,
        heldEmergencyContactPhone: null,
      })
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          isNotNull(bookings.identityUnconfirmedAt),
        ),
      )
      .returning({ tripId: bookings.tripId, personId: bookings.personId });
    if (!row) return null;
    if (carry) {
      await tx
        .update(peopleWithRemoved)
        .set({ emergencyContactName: carry.name, emergencyContactPhone: carry.phone })
        .where(
          and(eq(peopleWithRemoved.id, row.personId), eq(peopleWithRemoved.shopId, input.shopId)),
        );
    }
    await settleConfirmedPackageCoverage(tx, {
      shopId: input.shopId,
      bookingId: input.bookingId,
      personId: row.personId,
    });
    return row;
  });
  if (!booking) return false;
  if (booking === "contact_differs") return booking;
  const code = "identity_confirmed";
  const diver = await bookingDiverName(db, input.shopId, input.bookingId);
  if (diver) {
    await recordTripActivity(db, {
      shopId: input.shopId,
      tripId: booking.tripId,
      actorPersonId: input.actorPersonId,
      entry: { code, diver },
    });
  }
  await recordDiverActivity(db, {
    shopId: input.shopId,
    personId: booking.personId,
    actorPersonId: input.actorPersonId,
    code,
  });
  // The reschedule notice the hold skipped, once. After the trail, so a
  // send that throws cannot lose the record that the tap happened.
  await sendMissedRescheduleNotice(
    db,
    { shopId: input.shopId, bookingId: input.bookingId },
    notices,
  );
  return true;
}

/** What a split refused, as a code (`splitBookingIdentity`). */
export type SplitBookingIdentityResult =
  | {
      ok: true;
      personId: string;
      tripId: string;
      /** How many held seats moved onto the new record, this one included. */
      seats: number;
      /** The bookings that moved, this one first: each is owed its own release. */
      seatIds: string[];
    }
  | {
      ok: false;
      reason:
        | "not_held"
        | "name_required"
        | "medical_hold"
        | "date_of_birth_required"
        | "date_of_birth_invalid"
        | "age_unstated"
        | "email_in_use"
        /** Two moving seats hold different emergency contacts. */
        | "held_contact_conflict"
        /** The seat's departure is deleted, cancelled or back (security review Y4). */
        | "departure_closed";
    };

/** What the staffer told a split about the new diver, beyond a name. */
export type SplitBookingIdentityInput = {
  shopId: string;
  bookingId: string;
  actorPersonId: string;
  fullName: string;
  /**
   * `YYYY-MM-DD`, or blank. Required when any seat moving is on a course with
   * a minimum age, because the age check and the guardian co-signature rule
   * both fail open on a record with no date, and a minor split off a parent's
   * booking would otherwise read as an adult.
   */
  dateOfBirth?: string | null;
  /**
   * The staffer's "18 or older", for a split with no date of birth (H-20261007-held-seat-split-into,
   *). One of the two is required on every departure: the split
   * is for someone who is not the matched diver, often a minor booked with a
   * parent's email, and a blank date alone would read as an adult. Ignored
   * beside a date, which is the better answer; never enough on a course with
   * a minimum age, which measures a date.
   */
  adultAttested?: boolean;
  /** Optional, so the shop can send the new diver their own waiver link. */
  email?: string | null;
  phone?: string | null;
  /**
   * Other held seats to move onto the same new record: the ones the form
   * named (`sameNameHeldSeats`), and only those of them that are still
   * movable when the split runs (`movableSameNameSeats`). One person who
   * booked three dives with someone else's email is one record, not three.
   */
  sameNameSeatIds?: ReadonlyArray<string>;
};

/** The longest name a split accepts. */
const SPLIT_NAME_MAX = 200;

/** The comparable form of a booked-as name: what the same-name seats match on. */
function bookedAsKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Another held seat a split could move along with this one. */
export type SameNameHeldSeat = {
  bookingId: string;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  /** Its departure is a course with a minimum age: moving it needs a date of birth. */
  asksDateOfBirth: boolean;
};

/**
 * **One person is never on one departure twice.** Of the same-name held seats found beside a seat on
 * `primaryTripId`, the ones a split may move: none on the seat's own
 * departure, and none on a departure holding two or more of them, since two
 * seats on one boat under one name are two people and the split cannot tell
 * which one is standing at the counter. Those are split one at a time.
 */
export function movableSameNameSeats<T extends { tripId: string }>(
  primaryTripId: string,
  candidates: ReadonlyArray<T>,
): T[] {
  const perTrip = new Map<string, number>();
  for (const seat of candidates) perTrip.set(seat.tripId, (perTrip.get(seat.tripId) ?? 0) + 1);
  return candidates.filter(
    (seat) => seat.tripId !== primaryTripId && perTrip.get(seat.tripId) === 1,
  );
}

/**
 * For each held seat given, the *other* held seats the same matched diver
 * carries under the same booked-as name on a live departure that a split may
 * move with it (`movableSameNameSeats`), soonest first: what "Different
 * person" offers to move, named by departure. Seats with no
 * booked-as name, or nothing to move, are absent from the map.
 */
export async function sameNameHeldSeats(
  db: DbExecutor,
  shopId: string,
  seats: ReadonlyArray<{
    bookingId: string;
    personId: string;
    tripId: string;
    bookedAs: string | null;
  }>,
): Promise<Map<string, SameNameHeldSeat[]>> {
  const named = seats.filter((seat): seat is typeof seat & { bookedAs: string } =>
    Boolean(seat.bookedAs?.trim()),
  );
  const result = new Map<string, SameNameHeldSeat[]>();
  if (named.length === 0) return result;
  const held = await db
    .select({
      bookingId: bookings.id,
      personId: bookings.personId,
      bookedAs: bookings.identityBookedAs,
      tripId: trips.id,
      tripTitle: trips.title,
      startsAt: trips.startsAt,
      minimumAge: courses.minimumAge,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, shopId)))
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.personId, [...new Set(named.map((seat) => seat.personId))]),
        isNotNull(bookings.identityUnconfirmedAt),
        seatNotCancelled,
        eq(trips.shopId, shopId),
      ),
    )
    .orderBy(asc(trips.startsAt));
  for (const seat of named) {
    const candidates = held
      .filter(
        (row) =>
          row.bookingId !== seat.bookingId &&
          row.personId === seat.personId &&
          row.bookedAs !== null &&
          bookedAsKey(row.bookedAs) === bookedAsKey(seat.bookedAs),
      )
      .map((row) => ({
        bookingId: row.bookingId,
        tripId: row.tripId,
        tripTitle: row.tripTitle,
        startsAt: row.startsAt,
        asksDateOfBirth: row.minimumAge !== null,
      }));
    const movable = movableSameNameSeats(seat.tripId, candidates);
    if (movable.length > 0) result.set(seat.bookingId, movable);
  }
  return result;
}

/**
 * Staff answer "not the same person" to a booking flagged
 * `identity_unconfirmed` (H-20260724-one-person-per-email): the seat leaves the matched diver's record
 * and becomes a new diver of its own, named by the staffer (prefilled with
 * the name it was booked under).
 *
 * **It hands over nothing**, which is why it needs no blocking confirm while
 * the opposite answer does. The new record starts with only what the staffer
 * typed about the person in front of them: a name, a date of
 * birth or the staffer's "18 or older" (H-20261007-held-seat-split-into: one of the two on any
 * departure, and the date itself on a course with a minimum age, since the age
 * check and the guardian rule read the date and fail open without one; the
 * answer is filed with who gave it), and an optional
 * email or phone so the shop can send their own waiver. Never the matched
 * record's: an address another live record holds is refused (`email_in_use`),
 * and the shared address stays with the record that owns it. No cards, no
 * clean release. Readiness then blocks on what the new diver has not given
 * yet, which is the honest state. A wrong split is undone by merging the two
 * records (owner and manager), the same as any duplicate.
 *
 * **With `sameNameSeatIds`, other held seats booked under the same name and
 * matched to the same diver move too**, onto the one new record: someone who
 * booked three dives with a friend's email is one person, and three splits
 * would make three. A booking does not record who made it, so two strangers
 * who share a name are told apart only by the staffer: the box is unticked by
 * default and names each departure it would move. Never two seats on one
 * departure (`movableSameNameSeats`), the seat's own included. All of them or
 * none: a medical hold on any of them refuses the lot.
 *
 * What moves is what was about this seat rather than about the matched person:
 * the booking itself, the gear held for it, and the seat's unsigned release
 * links, with any half-filled answers and any delivery outcome on them
 * cleared, since nobody knows who typed them and the outcome was
 * about the matched diver's address. Staff notes stay with the matched person.
 *
 * **A signed release stays where it is filed.** `completeWaiver` refuses a
 * signature unless the typed name matches the record's diver, and on a held
 * seat that diver is the matched person, so every signed release on the seat
 * names them. It is their paper, in their record, export and erasure; moving
 * it would file another person's medical answers under the new diver. It is superseded all the same: it names someone
 * other than the seat's diver, so the seat asks for its own. A seat on a
 * medical hold, a referral unanswered or one the physician did not clear
 * (`isUnresolvedMedicalHold`), is refused (`medical_hold`) until a physician
 * clears it, since superseding it would lift the hold; the seat's releases
 * are locked first, so a questionnaire submitted mid-split cannot slip one in.
 *
 * The seat's order stays with the person it billed. An order is an invoice to
 * a Stripe customer by email, and the shared address belongs to the matched
 * record; the order still settles this seat through `booking_id`, which moved
 * with the booking.
 *
 * Every bearer link minted over this booking is revoked, and queued sends for
 * it dropped: they were addressed to the matched diver, and a readiness link
 * scoped to the booking would otherwise let them edit the new diver's
 * emergency contact (the same reasoning as `claimSeat`). Prepaid dives never
 * moved in the first place, because an unconfirmed seat spends none
 * (`settlePackageCoverage`). A cancelled seat is refused: there is nobody to
 * give a record to.
 *
 * Two trail lines, for the same reason `confirmBookingIdentity` writes two:
 * the departure's, and one on the matched person's record, which is where a
 * shop looks when a booking it remembers is no longer there.
 */
export async function splitBookingIdentity(
  db: AppDb,
  input: SplitBookingIdentityInput,
  notices: SendRescheduleNoticesOptions = {},
): Promise<SplitBookingIdentityResult> {
  const fullName = input.fullName.trim().slice(0, SPLIT_NAME_MAX);
  if (!fullName) return { ok: false, reason: "name_required" };
  const dateOfBirth = input.dateOfBirth?.trim() || null;
  if (dateOfBirth && !(isValidCalendarDate(dateOfBirth) && isPlausibleDateOfBirth(dateOfBirth))) {
    return { ok: false, reason: "date_of_birth_invalid" };
  }
  const email = input.email?.trim().toLowerCase() || null;
  type Refusal =
    | "not_held"
    | "medical_hold"
    | "date_of_birth_required"
    | "age_unstated"
    | "email_in_use"
    | "held_contact_conflict"
    | "departure_closed";
  type Split =
    | { refused: Refusal }
    | {
        refused: null;
        tripId: string;
        matchedPersonId: string;
        personId: string;
        seats: Array<{ bookingId: string; tripId: string }>;
      };
  let split: Split;
  try {
    split = await db.transaction(async (tx): Promise<Split> => {
      const now = nowDate();
      const [booking] = await lockSeatRows(
        tx
          .select({
            tripId: bookings.tripId,
            personId: bookings.personId,
            bookedAs: bookings.identityBookedAs,
            heldContactName: bookings.heldEmergencyContactName,
            heldContactPhone: bookings.heldEmergencyContactPhone,
            tripStatus: tripsWithDeleted.status,
            tripDeletedAt: tripsWithDeleted.deletedAt,
            endsAt: tripsWithDeleted.endsAt,
          })
          .from(bookings)
          .innerJoin(
            includingDeleted(tripsWithDeleted),
            and(
              eq(tripsWithDeleted.id, bookings.tripId),
              eq(tripsWithDeleted.shopId, bookings.shopId),
            ),
          )
          .where(
            and(
              eq(bookings.id, input.bookingId),
              eq(bookings.shopId, input.shopId),
              isNotNull(bookings.identityUnconfirmedAt),
              seatNotCancelled,
            ),
          )
          .limit(1),
        { of: bookings },
      );
      if (!booking) return { refused: "not_held" as const };
      // Only a seat on a departure still to come (security review Y4).
      if (
        booking.tripDeletedAt ||
        booking.tripStatus !== "scheduled" ||
        hasReturned(booking.endsAt, now)
      ) {
        return { refused: "departure_closed" as const };
      }

      // The other held seats booked under the same name and guessed onto the
      // same diver: the same guess, repeated. Only on a departure that
      // still exists (a deleted one has nobody to move), only those the form
      // named, and only those still movable now: never a second seat on one
      // departure (`movableSameNameSeats`), whatever the form posted.
      const requested = new Set(input.sameNameSeatIds ?? []);
      requested.delete(input.bookingId);
      const candidates =
        requested.size > 0 && booking.bookedAs
          ? await lockSeatRows(
              tx
                .select({
                  bookingId: bookings.id,
                  tripId: bookings.tripId,
                  endsAt: tripsWithDeleted.endsAt,
                  heldContactName: bookings.heldEmergencyContactName,
                  heldContactPhone: bookings.heldEmergencyContactPhone,
                })
                .from(bookings)
                .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
                .where(
                  and(
                    eq(bookings.shopId, input.shopId),
                    eq(bookings.personId, booking.personId),
                    ne(bookings.id, input.bookingId),
                    isNotNull(bookings.identityUnconfirmedAt),
                    seatNotCancelled,
                    sql`lower(trim(${bookings.identityBookedAs})) = lower(trim(${booking.bookedAs}))`,
                    eq(tripsWithDeleted.shopId, input.shopId),
                    eq(tripsWithDeleted.status, "scheduled"),
                    isNull(tripsWithDeleted.deletedAt),
                  ),
                ),
              { of: bookings },
            )
          : [];
      const siblings = movableSameNameSeats(
        booking.tripId,
        candidates.filter((seat) => !hasReturned(seat.endsAt, now)),
      ).filter((seat) => requested.has(seat.bookingId));
      const seats = [{ bookingId: input.bookingId, tripId: booking.tripId }, ...siblings];
      const seatIds = seats.map((seat) => seat.bookingId);

      // The contact the desk recorded for the person on any moving seat
      // is theirs, whichever seat it was written on; two
      // different ones are a question for the desk, not a pick made here
      // (dive-domain review H4).
      const heldContact = movingHeldContact([booking, ...siblings]);
      if (heldContact === "conflict") return { refused: "held_contact_conflict" as const };

      // A course with a minimum age measures it against this record, and so
      // does the guardian rule: a record with no date reads as an adult and
      // both fail open (H-20260724-certification-levels-agency-rules). The new diver is a stranger to the shop, so the
      // date is asked for here rather than left for the dock.
      if (!dateOfBirth) {
        const gated = await tx
          .select({ minimumAge: courses.minimumAge })
          .from(trips)
          .innerJoin(courses, eq(courses.id, trips.courseId))
          .where(
            and(
              inArray(
                trips.id,
                seats.map((seat) => seat.tripId),
              ),
              eq(trips.shopId, input.shopId),
              eq(courses.shopId, input.shopId),
              isNotNull(courses.minimumAge),
            ),
          )
          .limit(1);
        if (gated.length > 0) return { refused: "date_of_birth_required" as const };
        // Anywhere else, a blank date is an adult only by the staffer's word
        // (H-20261007-held-seat-split-into): it is what the guardian rule will read.
        if (!input.adultAttested) return { refused: "age_unstated" as const };
      }

      // Superseding a referral nobody has answered would lift the hold, and the
      // person at the counter would face a fresh questionnaire they have
      // already learned the answer to. The referral is answered
      // first; then the seat can go.
      // Every live release on every moving seat, locked: a questionnaire that
      // parks a referral commits before this read or waits until the split is
      // done.
      const live = await tx
        .select(WAIVER_STATE_COLUMNS)
        .from(waiverRecords)
        .where(
          and(
            eq(waiverRecords.shopId, input.shopId),
            inArray(waiverRecords.bookingId, seatIds),
            isNull(waiverRecords.supersededAt),
          ),
        )
        .for("update");
      if (live.some((row) => row.status === "medical_review" && !row.medicalClearedAt)) {
        return { refused: "medical_hold" as const };
      }

      // An address another live record holds stays with it: the shared inbox is
      // usually exactly that, and `people_shop_email_unique` would refuse it.
      if (email) {
        const [taken] = await tx
          .select({ id: people.id })
          .from(people)
          .where(and(eq(people.shopId, input.shopId), eq(people.email, email)))
          .limit(1);
        if (taken) return { refused: "email_in_use" as const };
      }

      const person = await createPerson(tx, {
        shopId: input.shopId,
        fullName,
        email,
        phone: await storedPhone(tx, input.shopId, input.phone?.trim() || null),
        origin: "identity_split",
        fields: {
          dateOfBirth,
          ...(dateOfBirth
            ? {}
            : { adultAttestedAt: now, adultAttestedByPersonId: input.actorPersonId }),
          // The contact the desk recorded for the person on this seat while
          // it was held is theirs: it goes onto their record.
          emergencyContactName: heldContact?.name ?? null,
          emergencyContactPhone: heldContact?.phone ?? null,
        },
      });
      await tx
        .update(bookings)
        .set({
          personId: person.id,
          offlineAssignmentGeneration: sql`case when ${bookings.personId} is distinct from ${person.id}::uuid then ${nextOfflineGeneration(bookings.offlineAssignmentGeneration)} else ${bookings.offlineAssignmentGeneration} end`,
          // A queued offline arrival saved before this was about another
          // person.
          seatReopenedAt: now,
          identityUnconfirmedAt: null,
          identityBookedAs: null,
          // A reason the desk gave while the seat was held was chosen about the
          // guess, so it does not travel to
          // the new record. That the desk turned somebody away does
          // (`turnedAwayAt` stays).
          turnedAwayReason: null,
          heldEmergencyContactName: null,
          heldEmergencyContactPhone: null,
        })
        .where(and(inArray(bookings.id, seatIds), eq(bookings.shopId, input.shopId)));

      // Any link or release on these seats may be the matched diver's: each
      // seat asks for its own. The token goes too, so a link already sent is
      // dead.
      await tx
        .update(waiverRecords)
        .set({ supersededAt: now })
        .where(
          and(
            eq(waiverRecords.shopId, input.shopId),
            inArray(waiverRecords.bookingId, seatIds),
            isNull(waiverRecords.supersededAt),
          ),
        );
      // Unsigned links follow the seat; nothing on them is sealed. Only what is
      // filed under the matched diver: a placeholder's (`claimSeat`) stays put.
      const movedLinks = await tx
        .update(waiverRecords)
        .set({
          personId: person.id,
          // How the link last reached the matched diver's inbox or phone: a
          // bounce or a provider id about *their* address, not the new diver's.
          deliveryError: null,
          deliveryProviderMessageId: null,
          deliveryProviderStatus: null,
          deliveryProviderStatusAt: null,
          movedFromPersonId: booking.personId,
          movedAt: now,
          movedByPersonId: input.actorPersonId,
        })
        .where(
          and(
            eq(waiverRecords.shopId, input.shopId),
            inArray(waiverRecords.bookingId, seatIds),
            eq(waiverRecords.personId, booking.personId),
            isNull(waiverRecords.signedAt),
            isNull(waiverRecords.integrityHash),
            isNull(waiverRecords.anonymizedAt),
          ),
        )
        .returning({ id: waiverRecords.id });
      // What was typed on them belongs to whoever typed it, never the matched
      // diver (security review M1): every door's draft goes.
      await clearWaiverDrafts(
        tx,
        input.shopId,
        movedLinks.map((row) => row.id),
      );

      for (const bookingId of seatIds) {
        await revokeBookingCapabilities(tx, { shopId: input.shopId, bookingId, now });
      }
      await tx
        .delete(notificationSendQueue)
        .where(
          and(
            eq(notificationSendQueue.shopId, input.shopId),
            inArray(notificationSendQueue.bookingId, seatIds),
            eq(notificationSendQueue.status, "queued"),
          ),
        );

      await tx
        .update(gearReservations)
        .set({ personId: person.id })
        .where(
          and(
            eq(gearReservations.shopId, input.shopId),
            inArray(gearReservations.bookingId, seatIds),
          ),
        );
      // A found item copies its owner from the seat; it follows the seat.
      await tx
        .update(lostItems)
        // Told means told to the diver the item named: for the new diver it is not
        // yet, so Tell must work again (review B1).
        .set({ personId: person.id, toldAt: null, toldChannel: null, updatedAt: nowDate() })
        .where(
          and(
            eq(lostItems.shopId, input.shopId),
            inArray(lostItems.bookingId, seatIds),
            sql`${lostItems.personId} is distinct from ${person.id}`,
          ),
        );
      // Staff notes stay filed under the matched person: a note was written while the seat read as theirs, and may
      // be about them, so it is theirs to keep, export and erase.
      return {
        refused: null,
        tripId: booking.tripId,
        matchedPersonId: booking.personId,
        personId: person.id,
        seats,
      };
    });
  } catch (error) {
    // Two splits racing for the same address: the loser is told it is taken,
    // the same as if it had lost the read above.
    if (email && isUniqueConstraintViolation(error)) return { ok: false, reason: "email_in_use" };
    throw error;
  }
  if (split.refused) return { ok: false, reason: split.refused };
  // One line per departure a seat moved off, so each departure's trail says
  // what happened to its own roster.
  for (const tripId of new Set(split.seats.map((seat) => seat.tripId))) {
    await recordTripActivity(db, {
      shopId: input.shopId,
      tripId,
      actorPersonId: input.actorPersonId,
      entry: { code: "identity_split", diver: fullName },
    });
  }
  await recordDiverActivity(db, {
    shopId: input.shopId,
    personId: split.matchedPersonId,
    actorPersonId: input.actorPersonId,
    code: "identity_split_off",
  });
  // Each moved seat missed the reschedule notice while it was held; the new
  // record's own address hears it once.
  for (const seat of split.seats) {
    await sendMissedRescheduleNotice(
      db,
      { shopId: input.shopId, bookingId: seat.bookingId },
      notices,
    );
  }
  return {
    ok: true,
    personId: split.personId,
    tripId: split.tripId,
    seats: split.seats.length,
    seatIds: split.seats.map((seat) => seat.bookingId),
  };
}
