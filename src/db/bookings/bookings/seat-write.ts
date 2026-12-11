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
import type { CreatePersonInput } from "@/db/people/people";
import { storedPhone } from "@/db/people/person-phone";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { bookings, people, peopleWithRemoved, personRoles, tripsWithDeleted } from "@/db/schema";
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
import { type PendingDeclaration, writeWalkIn } from "./create";
import { expireGroupHoldsOnTrip } from "./holds";
import { settlePackageCoverage } from "./packages";
import {
  advisable,
  type BookingAdmissionAdvisory,
  type BookingOutcome,
  type BookingRequest,
} from "./types";

/**
 * Does a tap on the counter's name prompt actually leave the identity in doubt?
 *
 * The prompt's candidates are `lower(full_name) = lower(typed)` **or**
 * `similarity() > 0.4` (`findSimilarDivers`), so the regular a shop has carded
 * fifteen times is on it every time a staffer spells the name right. Flagging
 * that seat put a blocker on the ordinary morning: twenty taps of confirm
 * identity before lunch, and the shop learns to tap it without reading it —
 * which spends exactly the credibility H-20260724-one-person-per-email's blocker needs to keep
 * (`dive-domain-expert`, the RFH-07 layer). So the tap alone no longer decides;
 * the same test the by-email path at `createBookingRecord` uses does, on the
 * name the staffer actually typed.
 *
 * The one case a matching spelling does not settle is the real "which John
 * Smith": when a second diver in this shop answers to that exact name, the
 * prompt listed both and the tap was a coin flip however well the spelling
 * agrees. Counted here rather than sent from the door, because a door
 * asserting its own ambiguity is a door that can forget to.
 */
async function nameMatchLeavesIdentityInDoubt(
  tx: DbExecutor,
  shopId: string,
  matched: { id: string; fullName: string },
  typedName: string,
): Promise<boolean> {
  // An empty typed name reads as disagreement, not as agreement: a door that
  // marks a tap as a guess and then sends nothing to compare it with must fail
  // towards the blocker.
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

/**
 * The row a booking with no email inserts for its new person: the typed name,
 * the stored phone, and whatever {@link FreshPersonDetails} the door carried.
 */
export async function noEmailPersonRow(
  tx: DbExecutor,
  req: BookingRequest,
  pendingInsert: { fullName: string; phone?: string },
): Promise<CreatePersonInput> {
  return {
    shopId: req.shopId,
    fullName: pendingInsert.fullName,
    email: null,
    phone: await storedPhone(tx, req.shopId, pendingInsert.phone),
    origin: bookingOrigin(req),
    fields: "personId" in req ? undefined : req.freshPerson,
  };
}

/** A seat the desk typed in is the counter's person; one a diver booked is the public's. */
export function bookingOrigin(req: BookingRequest): "counter" | "public_booking" {
  return req.actor === "staff" ? "counter" : "public_booking";
}

/**
 * Whether this departure takes a seat from this actor at all: still scheduled,
 * not held for conditions, not sailed — and, for a rehearsal, only from staff,
 * who seat its test divers (ADR 20261012-rehearsal-departures).
 */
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

/**
 * **What a party books against, read once.** Every seat of a party is on the
 * same departure, so the trip row is locked once, its group holds expired
 * once, and the held seats, sellable capacity, the trip's own requirements and
 * a course session's rule and crew are read once; the party then counts each
 * seat it writes as it goes (`held`), so a seat that no longer fits refuses the
 * whole party at that seat, as the per-seat read did. Per-diver checks (the
 * person, their cards, the course's card and age gates) still run per seat.
 *.
 */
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

/**
 * Lock the party's one departure and read what every seat is measured against.
 * Null when the departure is not there, and the first seat then says why.
 */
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
 * The columns that make a seat a member of its party, written with the seat.
 * Every seat past the organizer's own records which booking leads its party
 * (docs ADR 20260804-seat-claim-links) — the fact the claim-link surfaces
 * later read to answer "whose seats may this organizer hand out?". Written
 * even for a reactivated row, so a re-booked party member is claimable again.
 *
 * A party **staff** seat is stamped claimed as it is made (security review
 * N3): staff typed each name, so no claim link from the lead's readiness page
 * may re-point the seat to whoever opens it. The public party form's seats stay
 * claimable, which is what the claim link is for; a seat the lead declared
 * Under 18 has a contact the lead typed, which cannot prove a guardian.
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

/**
 * **One lock order for a seat: the departure's trip row, then the booking
 * row**. Every writer that touches both takes them in this order —
 * `createBookingRecord` below, `restoreBooking`, `setBookingParticipantType`,
 * and, through `lockSeatDeparture` (`./seat-locks.ts`), `markBookingNoShow`,
 * `undoBookingNoShow`, `checkInBooking`, `undoCheckInBooking` and the rail's
 * `recordRollCall`; and the crew's `recordCrewRollCall`, which locks its trip
 * read before a crew member's own seat (`./manifests.ts`). Two writers taking the pair in opposite orders deadlock
 * when they meet, and a staffer's tap fails. A path that goes on to lock an
 * *existing* booking takes the trip `for no key update`, so a transaction
 * that holds a booking and only needs a `KEY SHARE` on the trip (a roll-call
 * or activity insert's foreign key) is never stuck behind it.
 * `seat-lock-order.postgres.test.ts` races the pairs on a real server.
 */
export async function createBookingRecord(
  tx: DbExecutor,
  req: BookingRequest,
  /**
   * Where this seat's declaration goes instead of straight to the database —
   * see {@link flushDeclarations} for why the write cannot happen here.
   */
  pending: PendingDeclaration[],
  /** A party's shared trip-level reads; absent for a seat booked alone. */
  gate?: PartyTripGate,
): Promise<BookingOutcome> {
  if (!gate) await boundLockWaits(tx);
  // FOR NO KEY UPDATE (not FOR UPDATE, which also blocks every insert that
  // references the trip by foreign key) serializes concurrent bookings on the
  // same trip, as the roll-call and series paths do: under READ
  // COMMITTED two transactions could otherwise both read `booked = capacity-1`
  // and both insert. The unit suite runs on PGlite, which is single-connection
  // and therefore cannot exhibit the race — but this is no longer untested.
  // `src/db/bookings/bookings.postgres.test.ts` races two real connections for the last
  // seat against a genuine Postgres server in CI, and asserts exactly one wins.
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
  // The public form sells only the types this departure prices, and a course
  // session takes a non-diver only at a price the shop named, read on the
  // locked row (`participantTypeRefusal`).
  const typeRefusal = participantTypeRefusal({ actor: req.actor, participantType, trip });
  if (typeRefusal) return { ok: false, reason: typeRefusal };

  const resolved = await resolveBookingPerson(tx, req);
  if (!resolved.ok) return resolved;
  let { person, identityUnconfirmed, identityClaim } = resolved;
  const { pendingInsert } = resolved;

  // `seatHeld`, not "every status but cancelled": a seat a staffer marked
  // absent at the counter is the shop's to sell again, and this count is the
  // one gate every door that sells a seat lands on.
  //
  // **Two limits, both read under the trip-row lock above** (ADR
  // 20261007-participant-types). Every held seat counts against the boat —
  // a snorkeler and a rider are bodies like anyone else — and divers alone
  // count against `diver_capacity`. Never a pre-check: the counts are read
  // here, inside the transaction that inserts.
  //
  // **The boat's passenger places are the lower limit**:
  // `sellableCapacity` caps `trips.capacity` at the passenger certificate and
  // the hull's total-occupant capacity after reserving one place per assigned
  // crew member. Read under the trip lock, so crew edits and new grants
  // serialize; the boat row is shared-locked after it. A copied, rolled,
  // reinstated or otherwise over-limit departure still reaches this gate.
  //
  // A party reads all of this once, under the one lock it holds
  // (`openPartyTripGate`), and counts each seat it writes as it goes.
  const held = gate ? gate.held : await readTripOccupancy(tx, trip);
  const seatFull = seatRefusal(
    participantType,
    { ...trip, capacity: gate ? gate.capacity : await sellableCapacity(tx, trip) },
    held,
  );
  if (seatFull) {
    return { ok: false, reason: seatFull };
  }
  // The course session's own gates, after the boat's: staffing, the card, age
  // and the crew's ratio, decided in one place (`decideCourseAdmission`).
  // Enrollment is a diver's: a snorkeler or a rider on a course
  // session is a passenger beside the students, asked none of the card or age
  // gates and counted against none of the ratio.
  const courseRefusal = await courseSeatRefusal(tx, {
    trip,
    actor: req.actor,
    personId: person?.id,
    student: isDiver(participantType),
    studentsHeld: held.divers,
    session: gate?.courseSession,
  });
  if (courseRefusal) return { ok: false, reason: courseRefusal };

  // The trip's own cert/specialty/nitrox gate (DOM-M6). Every door that sells a
  // seat lands here — the public schedule form, `seatDiver`'s four staff doors,
  // the global add-booking flow, and a self-service reschedule — because they
  // all go through this one function; no call site re-implements it.
  //
  // Deliberately after capacity and the course gates, and before the walk-in's
  // person row is written: a full boat is refused as full rather than as a
  // prerequisite failure (a cheaper answer that says nothing about the diver),
  // and a refused walk-in leaves no orphan person behind.
  //
  // On a course session the course gate above *is* the admission rule and this
  // one stands down — continuing education dives at the sites it certifies
  // people for, so the itinerary's own gate would refuse the students the
  // course exists to create (`TripAdmissionInput.courseSession`).
  // **The sale-time certification gate informs; it does not refuse.**
  //
  // It used to return `trip_prerequisite` here and lose the sale. Three answers
  // reached this line on a gated charter: a rung at or above the requirement
  // (admitted), the select's own "Rather not say" default (admitted, since the
  // field is optional), and an honest lower rung — refused. So the only diver
  // it stopped was the one who answered truthfully and short, and the refusal
  // handed them the answer to give on the next attempt, which then persisted an
  // inflated claim onto their record. A gate that can be talked past has to
  // earn its refusals, and that one was punishing honesty
  //.
  //
  // The disclosure half is what does the work now, and it is stronger than the
  // stop ever was: the requirement is stated above the form, and each diver's
  // own answer is measured against it as they give it
  // (`BookingSections.tsx`'s `belowRequirementFor`).
  //
  // **Nothing about boarding changes.** `calculateReadiness` still clears on a
  // sighted card and nothing else, so this decides who may *buy* a seat, never
  // who may get on the boat. The advisory is carried out so a caller can say
  // what the trip asks; `blowout.ts` and `seat-claims.ts` still read
  // `decideTripAdmission` as a predicate and are untouched.
  const admission = await tripAdmissionFor(
    tx,
    req.shopId,
    trip.id,
    person,
    identityUnconfirmed,
    Boolean(trip.courseId),
    req.declared,
    participantType,
    gate?.tripRequirements,
  );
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

/**
 * **The seat itself**, once every gate in `createBookingRecord` has passed and
 * the person row exists: a cancelled seat for this diver on this departure is
 * reactivated as a new booking, anything else live is `already_booked`, and
 * otherwise a fresh row is inserted. Either way any prepaid dive covering it is
 * spent here, in the same transaction, and the seat's declaration is queued
 * for `flushDeclarations`.
 */
async function writeSeat(
  tx: DbExecutor,
  input: {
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
  },
): Promise<BookingOutcome> {
  const { req, trip, person, participantType, identityUnconfirmed, identityClaim } = input;
  const { admissionAdvisory, pending } = input;
  const partyColumns = partySeatColumns(input.gate, req);
  const [existing] = await tx
    .select()
    .from(bookings)
    .where(and(eq(bookings.tripId, trip.id), eq(bookings.personId, person.id)))
    .limit(1);
  if (existing && rowCanBeReactivated(existing.status, trip.startsAt)) {
    const link = await dateRequestOfferBookingFor(tx, {
      shopId: req.shopId,
      bookingId: existing.id,
    });
    if (link) {
      if (
        link.tripId !== req.tripId ||
        (req.dateRequestInterestId && link.requestId !== req.dateRequestInterestId)
      ) {
        return { ok: false, reason: "date_request_departure_conflict" };
      }
      if (!req.dateRequestInterestId && link.requestId) {
        const pinnedOffer = await lockDateRequestOffer(tx, {
          shopId: req.shopId,
          tripId: req.tripId,
          requestId: link.requestId,
          excludeBookingId: existing.id,
        });
        if (typeof pinnedOffer === "string") return { ok: false, reason: pinnedOffer };
      }
    }
  }
  if (existing) {
    if (!rowCanBeReactivated(existing.status, trip.startsAt)) {
      return { ok: false, reason: "already_booked" };
    }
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
        // A reactivated row is a new booking and takes this booking's type.
        // An old nitrox request rides along only for a diver: enriched air is
        // something a diver breathes, and the column's check refuses it on
        // anybody else's seat.
        participantType,
        bookedAs: participantType,
        ...(isDiver(participantType) ? {} : { wantsNitrox: false }),
        conditionsBriefedAt: trip.conditionsUpdatedAt,
        // A reactivated row is a *new* booking and starts this booking's own
        // answers rather than inheriting its earlier life's — the same
        // reasoning `partyLeadBookingId` and `referralSource` give below.
        diveIntent: req.diveIntent ?? null,
        reEntryAsk: req.reEntryAsk ?? null,
        // Re-booking this seat re-evaluates identity: a matching name now clears
        // any stale flag, a mismatch (re)raises it.
        ...bookingIdentityColumns(identityUnconfirmed, identityClaim, nowDate()),
        deliveryEmail: input.deliveryEmail,
        // A reactivated row starts a *new* booking and must not inherit party
        // membership from its earlier life: a stale `party_lead_booking_id`
        // would list this fresh, independent seat in the old organizer's claim
        // panel and let them mint a claim link over it — a takeover path, not
        // a convenience (docs ADR 20260804-seat-claim-links). A party booking
        // that reactivates a row re-stamps the linkage right after this
        // returns (`createBookingParty`).
        partyLeadBookingId: null,
        groupHoldUntil: null,
        groupHoldExpiredAt: null,
        claimedAt: null,
        contactTypedByLeadAt: null,
        // A seat past the party's lead is re-stamped in this same write.
        ...partyColumns,
        // "Running late" (J3) was said about the seat's earlier life.
        runningLateAt: null,
        // Same reasoning as the two lines above: a reactivated row is a *new* booking, so it
        // carries this booking's referral — including null, which un-credits a partner who did not
        // send this visit rather than letting a cancelled seat's old attribution ride along.
        //
        // The cost, stated: a caller that reactivates a cancelled *public* booking without passing
        // a referral — a staff reschedule, a seat claim — silently drops a genuine partner's credit
        // through an act nobody thinks of as touching attribution. Accepted over the alternative,
        // which is a stale credit surviving a cancellation nobody can see.
        referralSource: partnerReferralSlug(req.referralSource),
        minorDeclaredAt: req.minorDeclared ? nowDate() : null,
        declaredAge: req.minorDeclared ? (req.declaredAge ?? null) : null,
      })
      .where(eq(bookings.id, existing.id));
    await settlePackageCoverage(tx, {
      shopId: req.shopId,
      personId: person.id,
      bookingId: existing.id,
      identityUnconfirmed,
      trip,
      participantType,
    });
    pending.push({ req, personId: person.id, identityUnconfirmed });
    // The reopened row may already have been counted (a no-show waiting at the
    // dock holds its place), so a party re-reads rather than adding one.
    if (input.gate) input.gate.held = await heldSeatCounts(tx, trip.shopId, trip.id);
    return {
      ok: true,
      bookingId: existing.id,
      personId: person.id,
      personName: person.fullName,
      identityUnconfirmed,
      admissionAdvisory,
    };
  }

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
      // **Stamped by the application clock, not the column's `defaultNow()`.**
      //
      // `defaultNow()` is Postgres' clock, which `DIVEDAY_CLOCK` does not
      // reach — `src/test/db.ts`'s `dbNow` docblock is the long version. That
      // was harmless while nothing compared this column against an
      // app-stamped one; the diver's thread now does, asking whether
      // `rental_fit_profiles.fit_stated_at` predates this booking to decide
      // whether a diver is returning.
      //
      // A comparison that straddles the two clocks "compares a frozen instant
      // against a live one, and the row is selected only while the two happen
      // to fall in the right order" — and under the e2e harness the frozen
      // instant sits weeks behind the wall clock, so *every* fit looked like
      // last season's and every diver looked like a returning one. Both sides
      // of that comparison now come from the same clock.
      //
      // Production is unchanged: with no override the app clock is the live
      // one, so this is the same instant `defaultNow()` would have written,
      // give or take the round trip.
      createdAt: nowDate(),
    })
    .returning();
  if (!created) throw new Error("createBooking: booking insert returned no row");
  pending.push({ req, personId: person.id, identityUnconfirmed });
  if (input.gate) {
    input.gate.held = {
      aboard: input.gate.held.aboard + 1,
      divers: input.gate.held.divers + (isDiver(participantType) ? 1 : 0),
    };
  }

  // **A prepaid dive, spent on this seat** (ADR
  // 20260822-a-package-is-entitlements-not-money).
  //
  // Inside this transaction on purpose: the claim has to be serialised with the
  // seat itself, or two concurrent bookings read the same unused dive and both
  // take it. `consumeEntitlementsForBooking` takes the executor it is given
  // for exactly that reason, and each update's `consumed_at is null` predicate
  // makes the individual claim atomic.
  //
  // Settled through `setBookingPayment` like every other paid seat — there is
  // deliberately **no second path to "paid"**, because `PAYMENT_CLEARED` is
  // what readiness, the manifest and the counter all consult, and a fourth
  // spelling of that fact is how three surfaces come to disagree.
  //
  // Nothing happens for a shop with no packages, or a diver with no covering
  // dive left: `consumeEntitlementForBooking` returns null and the booking pays
  // the ordinary way.
  //
  // **Never under an unconfirmed identity.** `persistDeclaration` below already
  // refuses to write a certification claim when `identityUnconfirmed` is set,
  // on the H-20260724-one-person-per-email grounds that a statement made under a name disagreeing with the
  // matched row is not provably about that person. Spending that person's
  // prepaid property is the same act with a worse failure: anyone who knows a
  // regular's email could book seats in their name on the public form and drain
  // their package, and the victim's only notice would be a balance nothing
  // renders. Withheld, not forfeited:
  // `settleConfirmedPackageCoverage` spends them when staff clear the flag.
  await settlePackageCoverage(tx, {
    shopId: req.shopId,
    personId: person.id,
    bookingId: created.id,
    identityUnconfirmed,
    trip,
    participantType,
  });

  return {
    ok: true,
    bookingId: created.id,
    personId: person.id,
    personName: person.fullName,
    identityUnconfirmed,
    admissionAdvisory,
  };
}

/**
 * **Who this seat is for**, read under the trip lock before any gate decides.
 *
 * Returns the person row when one exists, or the row to write for a walk-in
 * once every gate has passed (`pendingInsert`; {@link writeWalkIn}), and
 * whether the match stands on something short of proof (H-20260724-one-person-per-email).
 */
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
  // Resolve the diver. A returning diver picked by identity reuses that exact
  // person row (the whole point of "enter once"); a walk-in is looked up by
  // email so a re-typed regular still collapses onto their record. A
  // soft-deleted person's email is free (matching createDiver): a rebooking
  // diver whose record staff removed gets a fresh person row, not a booking
  // attached to a record that's invisible on the roster. Any new walk-in row is
  // only written after the capacity gate passes (`pendingInsert`).
  let person: typeof peopleWithRemoved.$inferSelect | undefined;
  let pendingInsert: PendingWalkIn | null = null;
  // Set when this booking attached itself to an existing person on something
  // short of proof, and must not silently inherit that person's evidence
  // (H-20260724-one-person-per-email). One way in:
  //
  // the identity path carrying `fromNameMatch`, meaning the person id came off
  // the counter's name prompt rather than out of a search a staffer went
  // looking in, and the typed name disagreeing with the one on
  // file, or two divers answering to it. A different name on a known address
  // is no guess: it gets its own record (below), so it raises nothing.
  //
  // This is where the two counter doors part, on purpose: a seat picked from
  // the search list carries no `fromNameMatch` and lands released, namesake
  // or not, however the row was found (H-20260916-unconfirmed-identity-withhold-cost; the reasoning is on
  // `BookingPerson.fromNameMatch`).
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
      // Waits on a merge holding this row `for update`, then re-reads it: a
      // record merged away mid-booking is deleted by then and refused here,
      // instead of taking a seat the merge has already moved past. `key share`
      // is the weakest lock that does it, so two bookings for one diver never
      // block each other.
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
    const email = req.email?.trim().toLowerCase() || null;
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
        // A different name on an address the shop already holds is another
        // diver on a shared inbox: a record of their own,
        // holding no address, since the address stays with the record that
        // owns it — the same answer a party member on the lead's address and
        // a public package buyer get. Nothing of the matched diver's travels.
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

/**
 * A walk-in's person row, written only once every gate has passed.
 * `deliveryEmail` is the address typed for a diver on somebody else's inbox,
 * kept on the seat rather than the record (`bookings.delivery_email`).
 */
export type PendingWalkIn = {
  fullName: string;
  email: string | null;
  phone?: string;
  deliveryEmail?: string;
};
