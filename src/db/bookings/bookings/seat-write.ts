import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { arrivalTrailHighWater } from "@/db/boarding/arrival-provenance";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import {
  completeDateRequestOfferParty,
  dateRequestOfferBookingFor,
  lockDateRequestOffer,
  recordDateRequestOfferBooking,
} from "@/db/bookings/date-request-offer-bookings";
import type { DbExecutor } from "@/db/client";
import { resetReturnedTripCreditForReopenedBooking } from "@/db/money/trip-credit-release";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { bookings, people, peopleWithRemoved, personRoles, tripsWithDeleted } from "@/db/schema";
import { retireCourseCode } from "@/db/training/course-codes";
import { heldSeatCounts, sellableCapacity } from "@/db/trips/trips-queries";
import { rowCanBeReactivated } from "@/lib/boarding/no-show";
import {
  bookingIdentityColumns,
  type IdentityClaim,
  participantTypeRefusal,
} from "@/lib/bookings/booking-gates";
import {
  isDiver,
  type ParticipantType,
  type SeatCounts,
  seatRefusal,
} from "@/lib/bookings/participant-types";
import { toEmailOrNull } from "@/lib/people/email";
import { personNamesMatch } from "@/lib/people/person-name";
import { partnerReferralSlug } from "@/lib/public-site/referrals";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import {
  type CourseSessionRead,
  courseSeatRefusal,
  readCourseSession,
  readTripRequirements,
  type TripRequirementReads,
  tripAdmissionFor,
} from "./course-seats";
import type { PendingDeclaration } from "./create";
import { expireGroupHoldsOnTrip } from "./holds";
import { settlePackageCoverage } from "./packages";
import {
  advisable,
  type BookingAdmissionAdvisory,
  type BookingOutcome,
  type BookingRequest,
} from "./types";
import { type PendingWalkIn, writeWalkIn } from "./walk-in";

/**
 * Whether a counter name-prompt tap leaves identity in doubt (H-20260724-one-person-per-email): the typed name
 * disagrees with the record, or another diver here has that exact name. A correct spelling of a regular does not.
 */
async function nameMatchLeavesIdentityInDoubt(
  tx: DbExecutor,
  shopId: string,
  matched: { id: string; fullName: string },
  typedName: string,
): Promise<boolean> {
  // An empty typed name fails towards the blocker.
  if (!personNamesMatch(matched.fullName, typedName)) return true;
  const namesakes = await tx
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        eq(personRoles.role, "diver"),
        ne(people.id, matched.id),
        // The prompt's exact-match branch, restated: a namesake is another row
        // the staffer was offered under the same spelling.
        eq(sql`lower(${people.fullName})`, typedName.trim().toLowerCase()),
      ),
    )
    .limit(1);
  return namesakes.length > 0;
}

/** Whether the departure takes a seat from this actor; a rehearsal only from staff (ADR 20261012-rehearsal-departures). */
export function tripTakesSeatFrom(
  trip: typeof tripsWithDeleted.$inferSelect | undefined,
  actor: BookingRequest["actor"],
): trip is typeof tripsWithDeleted.$inferSelect {
  if (trip?.status !== "scheduled" || trip.conditionsHold) return false;
  const now = nowDate();
  if (actor !== "staff" && trip.startsAt.getTime() <= now.getTime()) return false;
  if (hasSailed(trip.startsAt, now)) return false;
  return actor === "staff" || !trip.isRehearsal;
}

/** A party's departure, locked and read once; each seat is counted as written (`held`), per-diver checks per seat. */
type PartyTripGate = {
  trip: typeof tripsWithDeleted.$inferSelect;
  capacity: number;
  held: SeatCounts;
  /** The first seat's booking, once written; every later seat names it as its lead. */
  leadBookingId: string | null;
  tripRequirements: () => Promise<TripRequirementReads>;
  courseSession: () => Promise<CourseSessionRead>;
};

function once<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= read();
    return pending;
  };
}

/** The departure's row, locked so concurrent sales on it serialize. */
async function lockTripForSeat(tx: DbExecutor, req: { shopId: string; tripId: string }) {
  const [trip] = await tx
    .select()
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.id, req.tripId),
        eq(tripsWithDeleted.shopId, req.shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update", { of: tripsWithDeleted });
  return trip;
}

async function readTripOccupancy(tx: DbExecutor, trip: typeof tripsWithDeleted.$inferSelect) {
  await expireGroupHoldsOnTrip(tx, trip.shopId, trip.id, nowDate());
  return heldSeatCounts(tx, trip.shopId, trip.id);
}

/** Lock the party's departure and read what every seat is measured against; null when missing. */
export async function openPartyTripGate(
  tx: DbExecutor,
  requests: BookingRequest[],
): Promise<PartyTripGate | null> {
  const first = requests[0];
  if (!first) return null;
  await boundLockWaits(tx);
  const trip = await lockTripForSeat(tx, first);
  if (!trip) return null;
  const held = await readTripOccupancy(tx, trip);
  const capacity = await sellableCapacity(tx, trip);
  return {
    trip,
    capacity,
    held,
    leadBookingId: null,
    tripRequirements: once(() => readTripRequirements(tx, trip.shopId, trip.id)),
    courseSession: once(() => readCourseSession(tx, trip)),
  };
}

/**
 * Party columns written with the seat (ADR 20260804-seat-claim-links), even on reactivation. A staff party seat is
 * stamped claimed (security review N3): staff typed each name, so no claim link may re-point it.
 */
function partySeatColumns(gate: PartyTripGate | undefined, req: BookingRequest) {
  if (!gate?.leadBookingId) return {};
  return {
    partyLeadBookingId: gate.leadBookingId,
    ...(req.actor === "staff"
      ? { claimedAt: nowDate() }
      : req.minorDeclared
        ? { contactTypedByLeadAt: nowDate() }
        : {}),
  };
}

/** Locks trip then booking, `lockSeat`'s order (`../seat-locks.ts`); an existing booking's path takes the trip `for no key update`. */
export async function createBookingRecord(
  tx: DbExecutor,
  req: BookingRequest,
  /** Declarations queued for {@link flushDeclarations}. */
  pending: PendingDeclaration[],
  /** A party's shared trip-level reads; absent for a seat booked alone. */
  gate?: PartyTripGate,
): Promise<BookingOutcome> {
  if (!gate) await boundLockWaits(tx);
  // FOR NO KEY UPDATE serializes bookings on one trip without blocking FK inserts; READ COMMITTED would
  // otherwise let two read `capacity-1` and both insert (`bookings.postgres.test.ts` races this on Postgres).
  const trip = gate ? gate.trip : await lockTripForSeat(tx, req);
  if (!tripTakesSeatFrom(trip, req.actor)) return { ok: false, reason: "trip_unavailable" };
  const dateOffer = req.dateRequestInterestId
    ? await lockDateRequestOffer(tx, {
        shopId: req.shopId,
        tripId: req.tripId,
        requestId: req.dateRequestInterestId,
        newLink: true,
      })
    : null;
  if (typeof dateOffer === "string") return { ok: false, reason: dateOffer };
  const participantType: ParticipantType = req.participantType ?? "diver";
  // Types the departure prices; a course session takes a non-diver only at a named price.
  const typeRefusal = participantTypeRefusal({ actor: req.actor, participantType, trip });
  if (typeRefusal) return { ok: false, reason: typeRefusal };

  const resolved = await resolveBookingPerson(tx, req);
  if (!resolved.ok) return resolved;
  let { person, identityUnconfirmed, identityClaim } = resolved;
  const { pendingInsert } = resolved;

  // `seatHeld`: an absent seat is the shop's to resell. Both limits read under the trip lock, never pre-checked
  // (ADR 20261007-participant-types): every body against the boat, divers against `diver_capacity`, all capped by
  // `sellableCapacity` (certificate and hull, less assigned crew).
  const held = gate ? gate.held : await readTripOccupancy(tx, trip);
  const seatFull = seatRefusal(
    participantType,
    { ...trip, capacity: gate ? gate.capacity : await sellableCapacity(tx, trip) },
    held,
  );
  if (seatFull) {
    return { ok: false, reason: seatFull };
  }
  // Course gates after the boat's (`decideCourseAdmission`); non-divers on a session face none of them.
  const courseRefusal = await courseSeatRefusal(tx, {
    trip,
    actor: req.actor,
    personId: person?.id,
    student: isDiver(participantType),
    studentsHeld: held.divers,
    session: gate?.courseSession,
  });
  if (courseRefusal) return { ok: false, reason: courseRefusal };

  // The trip's cert gate (DOM-M6), for every seat-selling door: after capacity and course gates, before a walk-in's
  // person row. On a course session it stands down (`TripAdmissionInput.courseSession`). It informs, never refuses:
  // refusing punished honest short answers. Boarding is unchanged: readiness still needs a sighted card.
  const admission = await tripAdmissionFor(tx, {
    shopId: req.shopId,
    trip,
    person,
    identityUnconfirmed,
    declared: req.declared,
    participantType,
    tripRequirements: gate?.tripRequirements,
  });
  if (!admission.admitted && !advisable(req, admission.refusal)) {
    return { ok: false, reason: "trip_prerequisite", refusal: admission.refusal };
  }
  const admissionAdvisory = admission.admitted ? undefined : admission.refusal;

  // A seat with no email of its own inserts a fresh person (`noEmailPersonRow`),
  // which this booking then stamps as its own.
  let madeByThisSeat = false;
  let deliveryEmail: string | null = null;
  if (!person && pendingInsert) {
    ({
      person,
      addressless: madeByThisSeat,
      deliveryEmail,
    } = await writeWalkIn(tx, req, pendingInsert));
  }
  // Only reachable on the identity path if the row vanished mid-transaction;
  // the walk-in path always has a pendingInsert. Guards the non-null uses below.
  if (!person) return { ok: false, reason: "person_not_found" };

  const outcome = await writeSeat(tx, {
    req,
    trip,
    person,
    participantType,
    identityUnconfirmed,
    identityClaim,
    deliveryEmail,
    admissionAdvisory,
    pending,
    gate,
  });
  let dateRequestPartyComplete: boolean | undefined;
  if (outcome.ok && dateOffer) {
    const linked = await recordDateRequestOfferBooking(tx, {
      shopId: req.shopId,
      offerId: dateOffer.offerId,
      bookingId: outcome.bookingId,
      partySize: dateOffer.partySize,
    });
    if (!linked) throw new Error("locked date request offer could not accept its booking");
    dateRequestPartyComplete = await completeDateRequestOfferParty(tx, {
      shopId: req.shopId,
      requestId: dateOffer.requestId,
      offerId: dateOffer.offerId,
      partySize: dateOffer.partySize,
      now: nowDate(),
    });
  }
  if (madeByThisSeat && outcome.ok) {
    await tx
      .update(peopleWithRemoved)
      .set({ createdByBookingId: outcome.bookingId })
      .where(
        and(
          eq(peopleWithRemoved.id, person.id),
          eq(peopleWithRemoved.shopId, req.shopId),
          isNull(peopleWithRemoved.createdByBookingId),
        ),
      );
  }
  return outcome.ok ? { ...outcome, dateRequestPartyComplete } : outcome;
}

const PRIOR_DIVERS_ANSWERS_CLEARED = {
  pickupTime: null,
  hotelPickupLocation: null,
  dietaryNote: null,
  lastDivedBand: null,
  courseNextStep: null,
  courseNextStepAt: null,
  courseNextStepByPersonId: null,
  courseMaterialsDoneAt: null,
  courseMaterialsDoneByPersonId: null,
  referredInAt: null,
  referredInByPersonId: null,
  referralFormAt: null,
  referralFormByPersonId: null,
  referralRecordAt: null,
  referralRecordByPersonId: null,
} satisfies Partial<typeof bookings.$inferInsert>;

type SeatWrite = {
  req: BookingRequest;
  trip: typeof tripsWithDeleted.$inferSelect;
  person: typeof peopleWithRemoved.$inferSelect;
  participantType: ParticipantType;
  identityUnconfirmed: boolean;
  identityClaim: IdentityClaim | null;
  /** The shared inbox this seat's mail goes to; null mails the person's own. */
  deliveryEmail: string | null;
  admissionAdvisory: BookingAdmissionAdvisory | undefined;
  pending: PendingDeclaration[];
  gate: PartyTripGate | undefined;
};

type SeatRow = typeof bookings.$inferSelect;

function seatWritten(
  { person, identityUnconfirmed, admissionAdvisory }: SeatWrite,
  bookingId: string,
) {
  return {
    ok: true as const,
    bookingId,
    personId: person.id,
    personName: person.fullName,
    identityUnconfirmed,
    admissionAdvisory,
  };
}

/** Write the seat once every gate passed: reactivate a cancelled one, refuse `already_booked`, or insert; spend a prepaid dive. */
async function writeSeat(tx: DbExecutor, input: SeatWrite): Promise<BookingOutcome> {
  const { req, trip, person } = input;
  const [existing] = await tx
    .select()
    .from(bookings)
    .where(and(eq(bookings.tripId, trip.id), eq(bookings.personId, person.id)))
    .limit(1);
  if (!existing) return insertSeat(tx, input);
  if (!rowCanBeReactivated(existing.status, trip.startsAt)) {
    return { ok: false, reason: "already_booked" };
  }
  const pinned = await pinnedOfferRefusal(tx, req, existing);
  return pinned ? { ok: false, reason: pinned } : reopenSeat(tx, input, existing);
}

type DateRequestOfferRefusal = Extract<Awaited<ReturnType<typeof lockDateRequestOffer>>, string>;

/** A cancelled seat a date-request offer holds reopens only for that offer. */
async function pinnedOfferRefusal(
  tx: DbExecutor,
  req: BookingRequest,
  existing: SeatRow,
): Promise<"date_request_departure_conflict" | DateRequestOfferRefusal | null> {
  const link = await dateRequestOfferBookingFor(tx, {
    shopId: req.shopId,
    bookingId: existing.id,
  });
  if (!link) return null;
  if (
    link.tripId !== req.tripId ||
    (req.dateRequestInterestId && link.requestId !== req.dateRequestInterestId)
  ) {
    return "date_request_departure_conflict";
  }
  if (!req.dateRequestInterestId && link.requestId) {
    const pinnedOffer = await lockDateRequestOffer(tx, {
      shopId: req.shopId,
      tripId: req.tripId,
      requestId: link.requestId,
      excludeBookingId: existing.id,
    });
    if (typeof pinnedOffer === "string") return pinnedOffer;
  }
  return null;
}

async function reopenSeat(
  tx: DbExecutor,
  input: SeatWrite,
  existing: SeatRow,
): Promise<BookingOutcome> {
  const { req, trip, person, participantType, identityUnconfirmed, identityClaim } = input;
  const partyColumns = partySeatColumns(input.gate, req);
  await resetReturnedTripCreditForReopenedBooking(tx, req.shopId, existing.id);
  await tx
    .update(bookings)
    .set({
      status: "booked",
      offlineAssignmentGeneration: sql`${nextOfflineGeneration(bookings.offlineAssignmentGeneration)}`,
      // A new life for the seat: the desk's trail is read from here on
      // (ADR 20261104-arrival-is-a-trail, decision 5).
      arrivalTrailAfterSeq: arrivalTrailHighWater,
      seatReopenedAt: nowDate(),
      // A new booking, so no turn-away from the row's last life.
      turnedAwayReason: null,
      turnedAwayAt: null,
      // Nor the refund its last cancel left owed: a later cancel decides again.
      cancellationRefundOwedAt: null,
      cancellationRefundOwedReason: null,
      cancellationRefundOwedBy: null,
      // A reactivated row takes this booking's type; nitrox rides along only for a diver (column check).
      participantType,
      bookedAs: participantType,
      ...(isDiver(participantType) ? {} : { wantsNitrox: false }),
      conditionsBriefedAt: trip.conditionsUpdatedAt,
      // A reactivated row starts with this booking's answers.
      diveIntent: req.diveIntent ?? null,
      reEntryAsk: req.reEntryAsk ?? null,
      // Re-booking this seat re-evaluates identity: a matching name now clears
      // any stale flag, a mismatch (re)raises it.
      ...bookingIdentityColumns(identityUnconfirmed, identityClaim, nowDate()),
      deliveryEmail: input.deliveryEmail,
      // Never inherit party membership: a stale `party_lead_booking_id` would let the old organizer claim this seat
      // (ADR 20260804-seat-claim-links). `createBookingParty` re-stamps it.
      partyLeadBookingId: null,
      groupHoldUntil: null,
      groupHoldExpiredAt: null,
      claimedAt: null,
      contactTypedByLeadAt: null,
      // A seat past the party's lead is re-stamped in this same write.
      ...partyColumns,
      // "Running late" (J3) was said about the seat's earlier life.
      runningLateAt: null,
      // This booking's referral, null included: a cancelled seat's old credit must not ride along, at the cost of a
      // reactivating caller without a referral dropping a genuine one.
      referralSource: partnerReferralSlug(req.referralSource),
      minorDeclaredAt: req.minorDeclared ? nowDate() : null,
      declaredAge: req.minorDeclared ? (req.declaredAge ?? null) : null,
      ...(identityUnconfirmed ? PRIOR_DIVERS_ANSWERS_CLEARED : {}),
    })
    .where(eq(bookings.id, existing.id));
  if (identityUnconfirmed) {
    await retireCourseCode(tx, { shopId: req.shopId, bookingId: existing.id });
  }
  await settlePackageCoverage(tx, {
    shopId: req.shopId,
    personId: person.id,
    bookingId: existing.id,
    identityUnconfirmed,
    trip,
    participantType,
  });
  input.pending.push({ req, personId: person.id, identityUnconfirmed });
  // The reopened row may already have been counted (a no-show waiting at the
  // dock holds its place), so a party re-reads rather than adding one.
  if (input.gate) input.gate.held = await heldSeatCounts(tx, trip.shopId, trip.id);
  return seatWritten(input, existing.id);
}

async function insertSeat(tx: DbExecutor, input: SeatWrite): Promise<BookingOutcome> {
  const { req, trip, person, participantType, identityUnconfirmed, identityClaim } = input;
  const partyColumns = partySeatColumns(input.gate, req);
  const [created] = await tx
    .insert(bookings)
    .values({
      shopId: req.shopId,
      tripId: trip.id,
      personId: person.id,
      participantType,
      bookedAs: participantType,
      conditionsBriefedAt: trip.conditionsUpdatedAt,
      diveIntent: req.diveIntent ?? null,
      reEntryAsk: req.reEntryAsk ?? null,
      ...bookingIdentityColumns(identityUnconfirmed, identityClaim, nowDate()),
      deliveryEmail: input.deliveryEmail,
      referralSource: partnerReferralSlug(req.referralSource),
      minorDeclaredAt: req.minorDeclared ? nowDate() : null,
      declaredAge: req.minorDeclared ? (req.declaredAge ?? null) : null,
      ...partyColumns,
      // App clock, not `defaultNow()`: the thread compares this to `rental_fit_profiles.fit_stated_at`, and mixing
      // clocks under the frozen e2e clock made every diver look returning (`src/test/db.ts`'s `dbNow`).
      createdAt: nowDate(),
    })
    .returning();
  if (!created) throw new Error("createBooking: booking insert returned no row");
  input.pending.push({ req, personId: person.id, identityUnconfirmed });
  if (input.gate) {
    input.gate.held = {
      aboard: input.gate.held.aboard + 1,
      divers: input.gate.held.divers + (isDiver(participantType) ? 1 : 0),
    };
  }

  // A prepaid dive spent on this seat in this transaction (ADR 20260822-a-package-is-entitlements-not-money),
  // atomic via `consumed_at is null`, settled through `setSeatSource` (no second path to paid).
  // Never under an unconfirmed identity, or a stranger could drain a regular's package;
  // `settleConfirmedPackageCoverage` spends it once staff confirm.
  await settlePackageCoverage(tx, {
    shopId: req.shopId,
    personId: person.id,
    bookingId: created.id,
    identityUnconfirmed,
    trip,
    participantType,
  });

  return seatWritten(input, created.id);
}

/** Who this seat is for, read under the trip lock; a walk-in's row is written after the gates (`pendingInsert`). */
async function resolveBookingPerson(
  tx: DbExecutor,
  req: BookingRequest,
): Promise<
  | { ok: false; reason: "person_not_found" }
  | {
      ok: true;
      person: typeof peopleWithRemoved.$inferSelect | undefined;
      pendingInsert: PendingWalkIn | null;
      identityUnconfirmed: boolean;
      identityClaim: IdentityClaim | null;
    }
> {
  // A picked diver reuses that row; a walk-in matches by email. A soft-deleted person's email is free.
  let person: typeof peopleWithRemoved.$inferSelect | undefined;
  let pendingInsert: PendingWalkIn | null = null;
  // Set when the match is short of proof (H-20260724-one-person-per-email): a counter name-prompt tap whose name
  // disagrees or is shared. A search pick lands released (H-20260916-unconfirmed-identity-withhold-cost).
  let identityUnconfirmed = false;
  // What the staffer is shown beside the matched record while the flag stands,
  // and what a split-off record is named (`splitBookingIdentity`).
  let identityClaim: IdentityClaim | null = null;
  if ("personId" in req) {
    [person] = await tx
      .select()
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.id, req.personId),
          eq(peopleWithRemoved.shopId, req.shopId),
          isNull(peopleWithRemoved.deletedAt),
        ),
      )
      .limit(1)
      // `key share` waits on a merge's lock, then refuses a merged-away row, without blocking other bookings.
      .for("key share");
    // A copied URL, a since-removed diver or a merged-away record must not book into this tenant.
    if (!person) return { ok: false, reason: "person_not_found" };
    identityUnconfirmed = req.fromNameMatch
      ? await nameMatchLeavesIdentityInDoubt(tx, req.shopId, person, req.fromNameMatch.typedName)
      : false;
    if (identityUnconfirmed && req.fromNameMatch) {
      identityClaim = { bookedAs: req.fromNameMatch.typedName.trim() };
    }
  } else if (req.unnamedGuest) {
    // A count is not an identity. Never resolve a placeholder against a supplied email.
    pendingInsert = { fullName: req.fullName.trim(), email: null };
    identityUnconfirmed = true;
    identityClaim = { bookedAs: req.fullName.trim() };
  } else {
    const email = toEmailOrNull(req.email);
    if (email) {
      [person] = await tx
        .select()
        .from(peopleWithRemoved)
        .where(
          and(
            eq(peopleWithRemoved.shopId, req.shopId),
            eq(peopleWithRemoved.email, email),
            isNull(peopleWithRemoved.deletedAt),
          ),
        )
        .limit(1)
        // As above: a record a merge is moving away is re-read once it lands.
        .for("key share");
      if (person && !personNamesMatch(person.fullName, req.fullName)) {
        // A different name on a known address is another diver: their own record, without the address.
        person = undefined;
        pendingInsert = {
          fullName: req.fullName.trim(),
          email: null,
          phone: req.phone,
          deliveryEmail: email,
        };
      } else if (!person) {
        pendingInsert = { fullName: req.fullName.trim(), email, phone: req.phone };
      }
    } else {
      // No email to dedup against — matching createDiver (src/features/people/divers/store.ts),
      // this always gets a fresh person row rather than guessing an identity.
      pendingInsert = { fullName: req.fullName.trim(), email: null, phone: req.phone };
    }
  }
  return { ok: true, person, pendingInsert, identityUnconfirmed, identityClaim };
}
