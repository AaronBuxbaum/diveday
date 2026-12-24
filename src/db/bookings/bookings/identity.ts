import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { revokeBookingCapabilities } from "@/db/bookings/booking-capability-lifecycle";
import { partFromEarlierParty } from "@/db/bookings/held-party";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { createPerson } from "@/db/people/people";
import { storedPhone } from "@/db/people/person-phone";
import { recordDiverActivity, recordTripActivity } from "@/db/platform/operations";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  bookings,
  courses,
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
import { moveUnsignedWaiverLinks, supersedeLiveWaivers } from "@/db/waivers/waiver-records";
import {
  type HeldContactChoice,
  heldContactCarry,
  movingHeldContact,
} from "@/lib/bookings/held-seat";
import { isPlausibleDateOfBirth } from "@/lib/people/age";
import { toEmailOrNull } from "@/lib/people/email";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import { settleConfirmedPackageCoverage } from "./packages";
import { bookingDiverName } from "./reads";

/**
 * Staff confirm a flagged booking is the attached person (H-20260724-one-person-per-email), clearing
 * `identity_unconfirmed_at`; false when nothing to do. It hands over the matched diver's release, cards and prepaid
 * dives (`settleConfirmedPackageCoverage`), so the actor is required: the trail, not the role list, makes it safe
 * (`src/lib/accounts/authz.ts`). Two trail lines: the departure's and the matched person's record.
 */
export async function confirmBookingIdentity(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    actorPersonId: string;
    /** Which emergency contact the confirmed record keeps when the held seat's differs; without it the confirm refuses. */
    heldContact?: HeldContactChoice;
  },
  notices: SendRescheduleNoticesOptions = {},
): Promise<boolean | "contact_differs"> {
  const booking = await db.transaction(async (tx) => {
    // The held seat's contact is never dropped silently (dive-domain review H3).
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
    );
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
  /** `YYYY-MM-DD` or blank; required on a course with a minimum age, since age and guardian rules fail open without it. */
  dateOfBirth?: string | null;
  /** The staffer's "18 or older" when there is no date (H-20261007-held-seat-split-into); never enough on a minimum-age course. */
  adultAttested?: boolean;
  /** Optional, so the shop can send the new diver their own waiver link. */
  email?: string | null;
  phone?: string | null;
  /** Other held seats to move onto the same new record, only those still movable (`movableSameNameSeats`). */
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

/** Same-name held seats a split may move: never on the seat's own departure or one holding two of them. */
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

/** For each held seat, the other movable same-name held seats of the same matched diver, soonest first. */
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
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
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

type SplitRefusal =
  | "not_held"
  | "medical_hold"
  | "date_of_birth_required"
  | "age_unstated"
  | "email_in_use"
  | "held_contact_conflict"
  | "departure_closed";
type Split =
  | { refused: SplitRefusal }
  | {
      refused: null;
      tripId: string;
      matchedPersonId: string;
      personId: string;
      seats: Array<{ bookingId: string; tripId: string }>;
    };

/** The held seat and its departure, locked: undefined when the seat is no longer held. */
async function lockHeldSeat(tx: DbExecutor, input: SplitBookingIdentityInput) {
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
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, bookings.shopId)),
      )
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          isNotNull(bookings.identityUnconfirmedAt),
          seatNotCancelled,
        ),
      ),
    { of: bookings },
  );
  return booking;
}

type HeldSeat = NonNullable<Awaited<ReturnType<typeof lockHeldSeat>>>;

// Same-name seats on a live departure that the form named and are still movable.
async function lockSameNameSeats(
  tx: DbExecutor,
  input: SplitBookingIdentityInput,
  booking: HeldSeat,
  now: Date,
) {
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
  return movableSameNameSeats(
    booking.tripId,
    candidates.filter((seat) => !hasReturned(seat.endsAt, now)),
  ).filter((seat) => requested.has(seat.bookingId));
}

// A date is required here: age and guardian rules fail open without one (H-20260724-certification-levels-agency-rules).
async function undatedSplitRefusal(
  tx: DbExecutor,
  input: SplitBookingIdentityInput,
  tripIds: string[],
): Promise<SplitRefusal | null> {
  const gated = await tx
    .select({ minimumAge: courses.minimumAge })
    .from(trips)
    .innerJoin(courses, eq(courses.id, trips.courseId))
    .where(
      and(
        inArray(trips.id, tripIds),
        eq(trips.shopId, input.shopId),
        eq(courses.shopId, input.shopId),
        isNotNull(courses.minimumAge),
      ),
    )
    .limit(1);
  if (gated.length > 0) return "date_of_birth_required";
  // Anywhere else, a blank date is an adult only by the staffer's word
  // (H-20261007-held-seat-split-into): it is what the guardian rule will read.
  return input.adultAttested ? null : "age_unstated";
}

// An unanswered referral refuses (superseding would lift the hold); live releases are locked first.
async function medicalHoldStands(
  tx: DbExecutor,
  shopId: string,
  seatIds: string[],
): Promise<boolean> {
  const live = await tx
    .select(WAIVER_STATE_COLUMNS)
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        inArray(waiverRecords.bookingId, seatIds),
        isNull(waiverRecords.supersededAt),
      ),
    )
    .for("update");
  return live.some((row) => row.status === "medical_review" && !row.medicalClearedAt);
}

// An address another live record holds stays with it: the shared inbox is
// usually exactly that, and `people_shop_email_unique` would refuse it.
async function emailHeldByAnother(tx: DbExecutor, shopId: string, email: string): Promise<boolean> {
  const [taken] = await tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.shopId, shopId), eq(people.email, email)))
    .limit(1);
  return taken !== undefined;
}

/** The split's writes: the seats, then what is filed on them, each following the seat or staying behind. */
async function moveSeatsToPerson(
  tx: DbExecutor,
  input: SplitBookingIdentityInput,
  move: { seatIds: string[]; fromPersonId: string; toPersonId: string; now: Date },
): Promise<void> {
  const { seatIds, fromPersonId, toPersonId, now } = move;
  await partFromEarlierParty(tx, input.shopId, seatIds);
  await tx
    .update(bookings)
    .set({
      personId: toPersonId,
      offlineAssignmentGeneration: sql`case when ${bookings.personId} is distinct from ${toPersonId}::uuid then ${nextOfflineGeneration(bookings.offlineAssignmentGeneration)} else ${bookings.offlineAssignmentGeneration} end`,
      // A queued offline arrival saved before this was about another
      // person.
      seatReopenedAt: now,
      identityUnconfirmedAt: null,
      identityBookedAs: null,
      // The held-seat reason stays behind; `turnedAwayAt` travels.
      turnedAwayReason: null,
      heldEmergencyContactName: null,
      heldEmergencyContactPhone: null,
    })
    .where(and(inArray(bookings.id, seatIds), eq(bookings.shopId, input.shopId)));

  // Any link or release on these seats may be the matched diver's: each
  // seat asks for its own. The token goes too, so a link already sent is
  // dead.
  await supersedeLiveWaivers(tx, { shopId: input.shopId, bookingIds: seatIds }, now);
  // Unsigned links follow the seat; nothing on them is sealed. Only what is
  // filed under the matched diver: a placeholder's (`claimSeat`) stays put.
  const movedLinks = await moveUnsignedWaiverLinks(tx, {
    shopId: input.shopId,
    bookingIds: seatIds,
    fromPersonId,
    toPersonId,
    actorPersonId: input.actorPersonId,
    now,
  });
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
  // A found item copies its owner from the seat; it follows the seat.
  await tx
    .update(lostItems)
    // Told means told to the diver the item named: for the new diver it is not
    // yet, so Tell must work again (review B1).
    .set({ personId: toPersonId, toldAt: null, toldChannel: null, updatedAt: nowDate() })
    .where(
      and(
        eq(lostItems.shopId, input.shopId),
        inArray(lostItems.bookingId, seatIds),
        sql`${lostItems.personId} is distinct from ${toPersonId}`,
      ),
    );
}

async function splitHeldSeat(
  tx: DbExecutor,
  input: SplitBookingIdentityInput,
  typed: {
    fullName: string;
    dateOfBirth: string | null;
    email: ReturnType<typeof toEmailOrNull>;
  },
): Promise<Split> {
  const { fullName, dateOfBirth, email } = typed;
  const now = nowDate();
  const booking = await lockHeldSeat(tx, input);
  if (!booking) return { refused: "not_held" };
  // Only a seat on a departure still to come (security review Y4).
  if (
    booking.tripDeletedAt ||
    booking.tripStatus !== "scheduled" ||
    hasReturned(booking.endsAt, now)
  ) {
    return { refused: "departure_closed" };
  }
  const siblings = await lockSameNameSeats(tx, input, booking, now);
  const seats = [{ bookingId: input.bookingId, tripId: booking.tripId }, ...siblings];
  const seatIds = seats.map((seat) => seat.bookingId);

  // Two different held contacts are a question for the desk (dive-domain review H4).
  const heldContact = movingHeldContact([booking, ...siblings]);
  if (heldContact === "conflict") return { refused: "held_contact_conflict" };

  if (!dateOfBirth) {
    const refused = await undatedSplitRefusal(
      tx,
      input,
      seats.map((seat) => seat.tripId),
    );
    if (refused) return { refused };
  }
  if (await medicalHoldStands(tx, input.shopId, seatIds)) return { refused: "medical_hold" };
  if (email && (await emailHeldByAnother(tx, input.shopId, email)))
    return { refused: "email_in_use" };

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
  await moveSeatsToPerson(tx, input, {
    seatIds,
    fromPersonId: booking.personId,
    toPersonId: person.id,
    now,
  });
  // Staff notes stay filed under the matched person: a note was written while the seat read as theirs, and may
  // be about them, so it is theirs to keep, export and erase.
  return {
    refused: null,
    tripId: booking.tripId,
    matchedPersonId: booking.personId,
    personId: person.id,
    seats,
  };
}

/**
 * "Not the same person" (H-20260724-one-person-per-email): the seat becomes a new diver with only what the staffer
 * typed (a date or "18 or older", H-20261007-held-seat-split-into; an address no live record holds). With
 * `sameNameSeatIds`, the same guess's other seats move too, all or none. The booking, its gear and unsigned links move;
 * signed releases stay with the matched person and are superseded; a medical hold refuses (`medical_hold`). Orders
 * stay; every bearer link is revoked; a cancelled seat is refused. Two trail lines, as `confirmBookingIdentity`.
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
  const email = toEmailOrNull(input.email);
  let split: Split;
  try {
    split = await db.transaction((tx) =>
      splitHeldSeat(tx, input, { fullName, dateOfBirth, email }),
    );
  } catch (error) {
    // Two splits racing for the same address: the loser is told it is taken,
    // the same as if it had lost the read above.
    if (violatesUniqueIndex(error, "people_shop_email_unique"))
      return { ok: false, reason: "email_in_use" };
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
