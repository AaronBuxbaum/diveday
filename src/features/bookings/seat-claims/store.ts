import {
  and,
  asc,
  desc,
  eq,
  getViewSelectedFields,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type AboardHold, heldAtTheDoor } from "@/db/boarding/aboard-at-sea";
import { seatCheckedIn, standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { getBookingReadiness } from "@/db/boarding/readiness";
import {
  type IssuedCapability,
  mintBookingCapabilities,
  revokeBookingCapabilities,
  staleClaimSeat,
  verifyBookingCapability,
} from "@/db/bookings/booking-capabilities";
import { partySeatGoesWithLead, tripAdmissionFor } from "@/db/bookings/bookings";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { createPerson, findOrCreatePerson } from "@/db/people/people";
import { storedPhone } from "@/db/people/person-phone";
import { recordTripActivity } from "@/db/platform/operations";
import { isUniqueConstraintViolation, unshownOrder } from "@/db/platform/query-helpers";
import {
  bookingPayments,
  bookings,
  cards,
  courses,
  includingDeleted,
  includingRemoved,
  lostItems,
  people,
  peopleWithRemoved,
  type Shop,
  shops,
  trips,
  tripsWithDeleted,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import { confirmClaimedSeat } from "@/db/waivers/waiver-issue";
import { WAIVER_STATE_COLUMNS } from "@/db/waivers/waiver-record-columns";
import { supersedeLiveWaivers } from "@/db/waivers/waiver-records";
import { type ThreadWaiverKey, threadWaiverKey } from "@/db/waivers/waivers-completion";
import { openWaiverInThread } from "@/db/waivers/waivers-requests";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { hasArrived } from "@/lib/boarding/presence";
import { hasVerifiedCertificationAtLeast } from "@/lib/boarding/readiness";
import { seatName } from "@/lib/bookings/held-seat";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import type { TripAdmissionRefusal } from "@/lib/bookings/trip-admission";
import { asLevelCard } from "@/lib/certifications/card-ledger";
import { seatListPriceCents } from "@/lib/money/deposits";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { personNamesMatch } from "@/lib/people/person-name";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { isCompletedWaiverCurrent, waiverClockInstant } from "@/lib/waivers/waivers";

/** Seat claims (ADR 20260804-seat-claim-links): each party member claims their own seat through a bearer `/claim/[token]` link. Claiming re-points the existing booking row; it never creates or frees a seat. An unclaimed seat boards as typed. */

/** `null` whenever this token cannot claim now; `getClaimPageState` says why. */
export type ClaimPageData = {
  shopId: string;
  shopName: string;
  shopSlug: string;
  defaultLocale: string;
  timezone: string;
  contactEmail: string | null;
  contactPhone: string | null;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  seatName: string;
  /** `bookings.minor_declared_at`: a parent or guardian signs with them (H-20261014-parent-signs-minor-release). */
  minorDeclared: boolean;
  /** False where the parent's door refuses, such as a teen with their own address. */
  parentCanSign: boolean;
};

export async function getClaimPageData(
  db: AppDb,
  token: string,
  now: Date = nowDate(),
): Promise<ClaimPageData | null> {
  const capability = await verifyBookingCapability(db, {
    token,
    purpose: "claim",
    now,
  });
  if (!capability) return null;
  const [row] = await db
    .select({ booking: bookings, trip: tripsWithDeleted, shop: shops, person: peopleWithRemoved })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, capability.bookingId), eq(bookings.shopId, capability.shopId)))
    .limit(1);
  if (!row) return null;
  if (!claimableNow(row.booking, row.trip, now)) return null;
  if (await seatSeenAtDesk(db, row.booking)) return null;
  const leadBookingId = row.booking.partyLeadBookingId;
  const lead =
    row.booking.minorDeclaredAt !== null && leadBookingId
      ? await leadSigningContext(db, row.shop.id, leadBookingId)
      : null;
  const door = lead
    ? await minorSeatDoor(db, row.shop.id, lead, row, { now, claimable: true })
    : null;
  return {
    shopId: row.shop.id,
    shopName: row.shop.name,
    shopSlug: row.shop.slug,
    defaultLocale: row.shop.defaultLocale,
    timezone: row.shop.timezone,
    contactEmail: row.shop.contactEmail,
    contactPhone: row.shop.contactPhone,
    tripId: row.trip.id,
    tripTitle: row.trip.title,
    startsAt: row.trip.startsAt,
    endsAt: row.trip.endsAt,
    seatName: seatName(row.person.fullName, row.booking),
    minorDeclared: row.booking.minorDeclaredAt !== null,
    parentCanSign: door === "sign",
  };
}

/**
 * What a dead claim link may say (ADR 20260827-first-light, decisions 3 and 4): a token matching a `claim` row names its shop and why the link is dead, from the seat and trip alone; nothing about who holds it. A token matching nothing names nothing.
 * Lasts until the row is pruned (`booking_capabilities` in `retention/rules.ts`); see docs/engineering/capability-telemetry-runbook.md.
 */
export type DeadClaimShop = Pick<Shop, "name" | "contactEmail" | "contactPhone" | "defaultLocale">;

export type DeadClaimCause = "trip_cancelled" | "seat_cancelled" | "claimed" | "departed" | "ended";

export type ClaimPageState =
  | { kind: "claimable"; data: ClaimPageData }
  | { kind: "dead"; shop: DeadClaimShop; cause: DeadClaimCause }
  | { kind: "unknown" };

export async function getClaimPageState(
  db: AppDb,
  token: string,
  now: Date = nowDate(),
): Promise<ClaimPageState> {
  const data = await getClaimPageData(db, token, now);
  if (data) return { kind: "claimable", data };
  const stale = await staleClaimSeat(db, token);
  if (!stale) return { kind: "unknown" };
  const { shop, seat, trip } = stale;
  return { kind: "dead", shop, cause: deadClaimCause(seat, trip, now) };
}

function deadClaimCause(
  seat: { status: string; claimedAt: Date | null },
  trip: { status: string; startsAt: Date; deletedAt: Date | null },
  now: Date,
): DeadClaimCause {
  if (trip.status === "cancelled" || trip.deletedAt !== null) return "trip_cancelled";
  if (seat.status === "cancelled") return "seat_cancelled";
  if (seat.claimedAt !== null) return "claimed";
  if (trip.startsAt <= now) return "departed";
  return "ended";
}

/**
 * The one claimability rule, shared by page and write: a live `booked`, unclaimed seat linked to its lead (ADR 20260804-seat-claim-links) on a scheduled trip that has not departed.
 * `conditions_hold` is not checked: a claim moves paperwork onto an existing seat, as `restoreBooking` reasons.
 */
/** A checked-in seat is not claimed from under the person at the counter. Read from the arrival trail; status says nothing about arrival. */
async function seatSeenAtDesk(
  db: DbExecutor,
  booking: Pick<typeof bookings.$inferSelect, "id" | "shopId" | "tripId">,
): Promise<boolean> {
  return hasArrived(await standingArrivalStatus(db, booking.shopId, booking.tripId, booking.id));
}

function claimableNow(
  booking: Pick<typeof bookings.$inferSelect, "status" | "partyLeadBookingId" | "claimedAt"> & {
    groupHoldUntil?: Date | null;
  },
  trip: Pick<typeof tripsWithDeleted.$inferSelect, "status" | "startsAt">,
  now: Date,
): boolean {
  return (
    booking.status === "booked" &&
    booking.partyLeadBookingId !== null &&
    booking.claimedAt === null &&
    (!booking.groupHoldUntil || booking.groupHoldUntil > now) &&
    trip.status === "scheduled" &&
    trip.startsAt > now
  );
}

export type ClaimSeatInput = {
  token: string;
  fullName: string;
  email: string;
  phone?: string;
  now?: Date;
};

export type ClaimSeatResult =
  | {
      ok: true;
      shopId: string;
      bookingId: string;
      tripId: string;
      personId: string;
      personName: string;
    }
  | { ok: false; reason: "invalid" | "course_prerequisite" | "already_booked" }
  | { ok: false; reason: "trip_prerequisite"; refusal: TripAdmissionRefusal };

/**
 * Verify the token, lock the seat, resolve the claimant, re-run admission on their evidence, re-point, and close every door the placeholder had:
 * - Supersede any current waiver of another person on this booking, or the booking-scoped join would board the claimant on the placeholder's signature.
 * - Revoke every capability on the booking: claims are one-shot, and older links must not reach the claimant's data.
 * Identity follows the public booking form (H-20260724-one-person-per-email): another name on a known address gets its own record with no address, so typing an email never inherits verified evidence.
 */
async function claimSeatRecord(tx: DbExecutor, input: ClaimSeatInput): Promise<ClaimSeatResult> {
  const now = input.now ?? nowDate();
  const capability = await verifyBookingCapability(tx, {
    token: input.token,
    purpose: "claim",
    now,
  });
  if (!capability) return { ok: false, reason: "invalid" };

  // The seat-granting lock: a second concurrent claim re-reads `claimed_at` and refuses.
  const [booking] = await lockSeatRows(
    tx
      .select()
      .from(bookings)
      .where(and(eq(bookings.id, capability.bookingId), eq(bookings.shopId, capability.shopId))),
  );
  if (!booking) return { ok: false, reason: "invalid" };
  const [trip] = await tx
    .select()
    .from(trips)
    .where(and(eq(trips.id, booking.tripId), eq(trips.shopId, capability.shopId)))
    .limit(1);
  if (!trip || !claimableNow(booking, trip, now) || (await seatSeenAtDesk(tx, booking))) {
    return { ok: false, reason: "invalid" };
  }

  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  // Look up without creating: a refused claim leaves no orphan person.
  const [atAddress] = await tx
    .select()
    .from(people)
    .where(and(eq(people.shopId, capability.shopId), eq(people.email, email)))
    .limit(1);
  // Another name on this address gets its own record below; nothing of this one's is read.
  const existing =
    atAddress && personNamesMatch(atAddress.fullName, fullName) ? atAddress : undefined;

  // On a course, the card gate fails closed as at booking (`course_prerequisite`). Minimum age is not checked: refusing on a typed email is an oracle (H-20260724-minimum-age-gate-fail); readiness still catches it.
  if (trip.courseId) {
    const [course] = await tx
      .select()
      .from(courses)
      .where(and(eq(courses.id, trip.courseId), eq(courses.shopId, capability.shopId)))
      .limit(1);
    if (course?.minimumCertificationLevel) {
      if (!existing) return { ok: false, reason: "course_prerequisite" };
      const [shop] = await tx
        .select({ timezone: shops.timezone })
        .from(shops)
        .where(eq(shops.id, capability.shopId))
        .limit(1);
      if (!shop) throw new Error(`claimSeatRecord: shop ${capability.shopId} not found`);
      const cardRows = await tx
        .select()
        .from(cards)
        .where(
          and(
            eq(cards.kind, "level"),
            eq(cards.shopId, capability.shopId),
            eq(cards.personId, existing.id),
            isNull(cards.deletedAt),
          ),
        )
        .then((rows) => rows.map(asLevelCard));
      if (!hasVerifiedCertificationAtLeast(cardRows, course.minimumCertificationLevel)) {
        return { ok: false, reason: "course_prerequisite" };
      }
    }
  }

  // The trip's gate on the claimant's evidence; unknown is admitted and readiness holds the boarding line.
  const admission = await tripAdmissionFor(tx, {
    shopId: capability.shopId,
    trip,
    person: existing ? { id: existing.id } : undefined,
    identityUnconfirmed: false,
    participantType: booking.participantType,
  });
  if (!admission.admitted) {
    return {
      ok: false,
      reason: "trip_prerequisite",
      refusal: admission.refusal,
    };
  }

  // One person, one seat (`bookings_trip_person_unique`). After every gate, so gate refusals do not reveal whether the email holds a seat.
  if (existing && existing.id !== booking.personId) {
    const [clash] = await tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(
        and(eq(bookings.tripId, trip.id), eq(bookings.personId, existing.id), seatNotCancelled),
      )
      .limit(1);
    if (clash) return { ok: false, reason: "already_booked" };
  }

  // Under a racing insert, `findOrCreatePerson` converges on the winner and says whether our name matches it.
  const found = existing
    ? { person: existing, nameMatches: true }
    : atAddress
      ? null
      : await findOrCreatePerson(tx, {
          shopId: capability.shopId,
          fullName,
          email,
          phone: input.phone,
          origin: "public_booking",
        });
  const person =
    found?.nameMatches === true
      ? found.person
      : await createPerson(tx, {
          shopId: capability.shopId,
          fullName,
          email: null,
          phone: await storedPhone(tx, capability.shopId, input.phone),
          origin: "public_booking",
        });

  if (existing && input.phone?.trim() && !person.phone) {
    await tx
      .update(peopleWithRemoved)
      .set({ phone: await storedPhone(tx, capability.shopId, input.phone) })
      .where(
        and(eq(peopleWithRemoved.id, person.id), eq(peopleWithRemoved.shopId, capability.shopId)),
      );
  }

  // Load-bearing: see the function comment.
  await supersedeLiveWaivers(
    tx,
    { shopId: capability.shopId, bookingIds: [booking.id], exceptPersonId: person.id },
    now,
  );

  await tx
    .update(bookings)
    .set({
      personId: person.id,
      offlineAssignmentGeneration: sql`case when ${bookings.personId} is distinct from ${person.id}::uuid then ${nextOfflineGeneration(bookings.offlineAssignmentGeneration)} else ${bookings.offlineAssignmentGeneration} end`,
      claimedAt: now,
      identityUnconfirmedAt: null,
      identityBookedAs: null,
      // On a shared inbox, mail goes there; otherwise to the record's address.
      deliveryEmail: found?.nameMatches === true ? null : email,
    })
    .where(eq(bookings.id, booking.id));

  // A found item follows the seat; a Tell to the placeholder is not one to the claimant.
  await tx
    .update(lostItems)
    .set({ personId: person.id, toldAt: null, toldChannel: null, updatedAt: now })
    .where(
      and(
        eq(lostItems.shopId, capability.shopId),
        eq(lostItems.bookingId, booking.id),
        sql`${lostItems.personId} is distinct from ${person.id}`,
      ),
    );

  // Every purpose: any earlier capability was authority over the placeholder's seat.
  await revokeBookingCapabilities(tx, {
    shopId: capability.shopId,
    bookingId: booking.id,
    now,
  });

  return {
    ok: true,
    shopId: capability.shopId,
    bookingId: booking.id,
    tripId: trip.id,
    personId: person.id,
    personName: person.fullName,
  };
}

/** The re-point in one transaction; the caller owes `settleClaimedSeat` after its response. */
export async function claimPartySeatRecord(
  db: AppDb,
  input: ClaimSeatInput,
): Promise<ClaimSeatResult> {
  return db
    .transaction((tx) => claimSeatRecord(tx, input))
    .catch((error: unknown): ClaimSeatResult => {
      // Two concurrent new-email claims on two seats both pass the serial check; the unique index catches the second, reported as the serial refusal.
      if (isUniqueConstraintViolation(error)) return { ok: false, reason: "already_booked" };
      throw error;
    });
}

/** Each step best-effort, so a mail outage never costs a claim. */
export async function settleClaimedSeat(
  db: AppDb,
  outcome: Extract<ClaimSeatResult, { ok: true }>,
): Promise<void> {
  try {
    await trackEvent({ name: "seat_claimed", source: "diver" });
  } catch (error) {
    log("seat_claim.event_failed", "error", {
      bookingId: outcome.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
  try {
    await confirmClaimedSeat(db, outcome.shopId, outcome.bookingId);
  } catch (error) {
    log("seat_claim.confirmation_failed", "error", {
      bookingId: outcome.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
  try {
    await recordTripActivity(db, {
      shopId: outcome.shopId,
      tripId: outcome.tripId,
      actorPersonId: outcome.personId,
      entry: { code: "seat_claimed" },
    });
  } catch (error) {
    log("seat_claim.activity_record_failed", "error", {
      bookingId: outcome.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}

export async function claimPartySeat(db: AppDb, input: ClaimSeatInput): Promise<ClaimSeatResult> {
  const outcome = await claimPartySeatRecord(db, input);
  if (outcome.ok) await settleClaimedSeat(db, outcome);
  return outcome;
}

export type PartySeatClaim = {
  paymentStatus: string | null;
  seatPriceCents: number | null;
  groupHoldUntil: Date | null;
  groupHoldExpired: boolean;
  bookingId: string;
  differentDeparture: boolean;
  seatHeld: boolean;
  /** The organizer's typing until claimed, the claimant after. */
  seatName: string;
  claimed: boolean;
  /** One booking-scoped fact, never readiness: the organizer may know a seat signed, but a card awaiting the shop is not theirs. Rendered only as the party aggregate. */
  waiverSigned: boolean;
  /** ADR 20261007-participant-types: so each unclaimed seat is priced at its own fare. */
  participantType: ParticipantType;
  /** The lead may sign as parent (ADR 20261014-parent-signs-minor-release): unclaimed, declared "Under 18", not held, claimable, owing a waiver. `openMinorSeatWaiver` re-derives it. */
  signForMinor: boolean;
  /** `send_link` when a release is owed but the parent's door refuses; `physician` when the child's medical referred them. Null otherwise. */
  minorNote: "send_link" | "physician" | null;
  /** Unclaimed and still `booked` (`cancelUnclaimedPartySeats`). */
  cancelsWithLead: boolean;
  /** Null for a claimed seat, and when issuing failed: the panel shows the name with no link. */
  claim: IssuedCapability | null;
  /** A seat fact only; whether the page may charge is `canPayPartySeats`. */
  payable: boolean;
};

const partyLead = alias(bookings, "party_lead");

/**
 * Authorization is the caller's verified capability over the lead booking; only seats with that `party_lead_booking_id` in this shop are reachable. Links are recomputed each render, so a reload writes nothing. After departure no links are minted.
 * Ordered seat time, name, then booking id: a party's seats share one millisecond, so a uuid tiebreak alone flipped the panel's order. `full_name`'s ICU collation orders names, but not alphabetically as a user would search.
 */
export async function issuePartySeatClaims(
  db: AppDb,
  input: { shopId: string; leadBookingId: string; now?: Date; issueClaims?: boolean },
): Promise<PartySeatClaim[]> {
  const now = input.now ?? nowDate();
  const rows = await db
    .select({
      // Only what the panel reads. Email, birth date and removal stamps feed `minorSeatDoor` and never leave the server.
      booking: {
        id: bookings.id,
        personId: bookings.personId,
        status: bookings.status,
        groupHoldUntil: bookings.groupHoldUntil,
        groupHoldExpiredAt: bookings.groupHoldExpiredAt,
        tripId: bookings.tripId,
        partyLeadBookingId: bookings.partyLeadBookingId,
        claimedAt: bookings.claimedAt,
        minorDeclaredAt: bookings.minorDeclaredAt,
        identityUnconfirmedAt: bookings.identityUnconfirmedAt,
        identityBookedAs: bookings.identityBookedAs,
        participantType: bookings.participantType,
        checkedIn: seatCheckedIn,
      },
      person: {
        fullName: peopleWithRemoved.fullName,
        email: peopleWithRemoved.email,
        dateOfBirth: peopleWithRemoved.dateOfBirth,
        deletedAt: peopleWithRemoved.deletedAt,
        anonymizedAt: peopleWithRemoved.anonymizedAt,
      },
      trip: {
        status: tripsWithDeleted.status,
        startsAt: tripsWithDeleted.startsAt,
        endsAt: tripsWithDeleted.endsAt,
        priceCents: tripsWithDeleted.priceCents,
        snorkelerPriceCents: tripsWithDeleted.snorkelerPriceCents,
        riderPriceCents: tripsWithDeleted.riderPriceCents,
      },
      waiver: WAIVER_STATE_COLUMNS,
      // In the same statement: no extra round trip on a page the render-cost ratchet counts.
      generation: sql<number | null>`(${db
        .select({ materialGeneration: waiverTemplates.materialGeneration })
        .from(waiverTemplates)
        .where(and(eq(waiverTemplates.shopId, input.shopId), isNull(waiverTemplates.deletedAt)))
        .orderBy(...unshownOrder(desc(waiverTemplates.createdAt), desc(waiverTemplates.id)))
        .limit(1)})`,
      leadTripId: partyLead.tripId,
      course: courses,
      paymentStatus: bookingPayments.status,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, input.shopId)),
    )
    // The current waiver only: a superseded record is withdrawn paperwork.
    .leftJoin(
      waiverRecords,
      and(eq(waiverRecords.bookingId, bookings.id), isNull(waiverRecords.supersededAt)),
    )
    // The lead's departure beside every seat: a moved seat does not go with the lead's cancel.
    .leftJoin(
      partyLead,
      and(eq(partyLead.id, bookings.partyLeadBookingId), eq(partyLead.shopId, input.shopId)),
    )
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.partyLeadBookingId, input.leadBookingId),
        or(seatNotCancelled, isNotNull(bookings.groupHoldExpiredAt)),
      ),
    )
    .orderBy(asc(bookings.createdAt), asc(peopleWithRemoved.fullName), asc(bookings.id));
  // A seat counted aboard past its time stays (H-20261015-aboard-diver-removal-at).
  const onLeadTrip = rows.filter((row) => row.booking.tripId === row.leadTripId);
  const onLead = onLeadTrip[0];
  const held = onLead
    ? await heldAtTheDoor(db, {
        shopId: input.shopId,
        tripId: onLead.booking.tripId,
        startsAt: onLead.trip.startsAt,
        now,
        bookingIds: onLeadTrip.map((row) => row.booking.id),
      })
    : new Map<string, AboardHold>();
  // A fixed number of statements, whatever the party size.
  const claimable = rows.filter((row) => claimableNow(row.booking, row.trip, now));
  // The lead's signing context only for a declared minor, beside the mint.
  const [lead, claims] = await Promise.all([
    rows.some((row) => row.booking.minorDeclaredAt !== null)
      ? leadSigningContext(db, input.shopId, input.leadBookingId)
      : null,
    input.issueClaims === false
      ? new Map<string, IssuedCapability>()
      : mintBookingCapabilities(db, {
          shopId: input.shopId,
          seats: claimable.map((row) => ({
            bookingId: row.booking.id,
            tripEndsAt: row.trip.endsAt,
          })),
          purpose: "claim",
          now,
        }),
  ]);
  const seats: PartySeatClaim[] = [];
  for (const row of rows) {
    const door = await minorSeatDoor(db, input.shopId, lead, row, {
      now,
      claimable: claimableNow(row.booking, row.trip, now),
    });
    seats.push({
      bookingId: row.booking.id,
      paymentStatus: row.paymentStatus,
      seatPriceCents: seatListPriceCents(row.trip, row.course, row.booking.participantType),
      groupHoldUntil: row.booking.groupHoldUntil,
      groupHoldExpired: row.booking.groupHoldExpiredAt !== null,
      differentDeparture: row.booking.tripId !== row.leadTripId,
      seatHeld: seatIsHeld(row.booking.status),
      // A held seat keeps its booked name: the matched record's name would reveal whose email it is.
      seatName: seatName(row.person.fullName, row.booking),
      claimed: row.booking.claimedAt !== null,
      // The sign-once question: an aged or out-of-date release is signed again.
      waiverSigned: row.waiver
        ? isCompletedWaiverCurrent(
            row.waiver,
            row.generation === null ? null : Number(row.generation),
            waiverClockInstant({ now, startsAt: row.trip.startsAt, endsAt: row.trip.endsAt }),
          )
        : false,
      participantType: row.booking.participantType,
      signForMinor: door === "sign",
      minorNote: door === "send_link" || door === "physician" ? door : null,
      cancelsWithLead:
        partySeatGoesWithLead(row.booking) &&
        row.booking.tripId === row.leadTripId &&
        !held.has(row.booking.id),
      payable:
        row.booking.status === "booked" &&
        (!row.booking.groupHoldUntil || row.booking.groupHoldUntil > now) &&
        row.booking.claimedAt === null &&
        row.booking.tripId === row.leadTripId &&
        seatListPriceCents(row.trip, row.course, row.booking.participantType) !== null &&
        !isCapturedPaymentStatus(row.paymentStatus) &&
        row.paymentStatus !== "waived",
      claim: claims.get(row.booking.id) ?? null,
    });
  }
  return seats;
}

/**
 * The seat's half of "may the lead sign as parent?":
 * - unclaimed, declared "Under 18", not held, still claimable;
 * - a person this booking made (`seatPersonIsThisBookings`): the lead never signs for a diver the shop already knows;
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
  const ownEmail = person.email?.trim().toLowerCase() || null;
  const leadEmail = context.leadEmail?.trim().toLowerCase() || null;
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

async function leadSigningContext(
  db: AppDb,
  shopId: string,
  leadBookingId: string,
): Promise<{ leadEmail: string | null; timezone: string } | null> {
  const [row] = await db
    .select({ email: people.email, timezone: shops.timezone })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), isNull(people.anonymizedAt)))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(and(eq(bookings.id, leadBookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  return row ? { leadEmail: row.email, timezone: row.timezone } : null;
}

/** Stamped by this booking (`people.created_by_booking_id`), no other booking, and no release elsewhere. A walk-in or merged-in record has history or another stamp, so the lead never signs for them. */
async function seatPersonIsThisBookings(
  db: AppDb,
  shopId: string,
  booking: Pick<typeof bookings.$inferSelect, "id" | "personId">,
): Promise<boolean> {
  const [stamped] = await db
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.id, booking.personId),
        eq(people.shopId, shopId),
        eq(people.createdByBookingId, booking.id),
      ),
    )
    .limit(1);
  if (!stamped) return false;
  const [otherBooking] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.personId, booking.personId),
        ne(bookings.id, booking.id),
      ),
    )
    .limit(1);
  if (otherBooking) return false;
  const [otherRelease] = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, booking.personId),
        or(isNull(waiverRecords.bookingId), ne(waiverRecords.bookingId, booking.id)),
      ),
    )
    .limit(1);
  return !otherRelease;
}

const PARENT_SIGNABLE_BLOCKERS = new Set([
  "waiver_not_sent",
  "waiver_pending",
  "guardian_signature_missing",
]);

/**
 * One answer for the lead's panel, the claim page and `openMinorSeatWaiver`:
 * - `sign`: the parent's door is open and a release is owed;
 * - `physician`: the child's medical referred them, which a parent cannot answer;
 * - `send_link`: a release is owed but the door refuses;
 * - null: nothing to say.
 */
async function minorSeatDoor(
  db: AppDb,
  shopId: string,
  lead: { leadEmail: string | null; timezone: string } | null,
  row: {
    booking: Pick<
      typeof bookings.$inferSelect,
      "id" | "personId" | "claimedAt" | "minorDeclaredAt" | "identityUnconfirmedAt"
    >;
    person: Pick<
      typeof peopleWithRemoved.$inferSelect,
      "email" | "dateOfBirth" | "deletedAt" | "anonymizedAt"
    >;
  },
  context: { now: Date; claimable: boolean },
): Promise<"sign" | "send_link" | "physician" | null> {
  const { booking, person } = row;
  if (
    !context.claimable ||
    booking.claimedAt !== null ||
    booking.minorDeclaredAt === null ||
    booking.identityUnconfirmedAt !== null
  ) {
    return null;
  }
  const readiness = await getBookingReadiness(db, shopId, booking.id);
  const codes = new Set<string>(readiness?.blockers.map((blocker) => blocker.code) ?? []);
  const owed = [...PARENT_SIGNABLE_BLOCKERS].some((code) => codes.has(code));
  const parentsDoor =
    lead !== null &&
    minorSeatSignable(booking, person, { ...lead, ...context }) &&
    (await seatPersonIsThisBookings(db, shopId, booking));
  if (parentsDoor && owed) return "sign";
  if (parentsDoor && codes.has("medical_review")) return "physician";
  return owed ? "send_link" : null;
}

/** Every fact re-read rather than trusted from a form; null unless this lead's live seat in this shop. */
async function minorSeatForLead(
  db: AppDb,
  input: { shopId: string; leadBookingId: string; seatBookingId: string; now: Date },
) {
  const [row] = await db
    .select({
      booking: bookings,
      trip: getViewSelectedFields(trips),
      person: getViewSelectedFields(people),
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, input.shopId)))
    .innerJoin(
      people,
      and(
        eq(people.id, bookings.personId),
        eq(people.shopId, input.shopId),
        isNull(people.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(bookings.id, input.seatBookingId),
        eq(bookings.shopId, input.shopId),
        eq(bookings.partyLeadBookingId, input.leadBookingId),
        seatNotCancelled,
      ),
    )
    .limit(1);
  if (!row) return null;
  const lead = await leadSigningContext(db, input.shopId, input.leadBookingId);
  if (!lead) return null;
  const claimable = claimableNow(row.booking, row.trip, input.now);
  const door = await minorSeatDoor(db, input.shopId, lead, row, { now: input.now, claimable });
  return { row, door };
}

/**
 * A parent signs a child's release from their own page (ADR 20261014-parent-signs-minor-release). The lead's verified `readiness` capability is the authority; the seat is re-checked here.
 * Opens the seat's booking-scoped release in the lead's thread; no waiver link is handed out. The page asks for the guardian's card, and a later claim supersedes it.
 */
export async function openMinorSeatWaiver(
  db: AppDb,
  input: { shopId: string; leadBookingId: string; seatBookingId: string; now?: Date },
): Promise<{ ok: true; recordId: string } | { ok: false }> {
  const now = input.now ?? nowDate();
  const seat = await minorSeatForLead(db, { ...input, now });
  if (seat?.door !== "sign") return { ok: false };
  const opened = await openWaiverInThread(db, {
    shopId: input.shopId,
    bookingId: seat.row.booking.id,
    // A seat moved since refuses.
    expectedPersonId: seat.row.person.id,
    expectedTripId: seat.row.trip.id,
    now,
  });
  return opened.ok ? { ok: true, recordId: opened.recordId } : { ok: false };
}

/** For a verified lead: the seat's current release while the panel's door is open, re-read each render. `physician` opens only the receipt and the doctor's page, never a second signature. */
export async function partySeatWaiverKey(
  db: AppDb,
  input: { shopId: string; leadBookingId: string; seatBookingId: string; now?: Date },
): Promise<{ door: "sign" | "physician"; key: ThreadWaiverKey } | null> {
  const seat = await minorSeatForLead(db, { ...input, now: input.now ?? nowDate() });
  if (!seat || (seat.door !== "sign" && seat.door !== "physician")) return null;
  const key = await threadWaiverKey(
    db,
    { shopId: input.shopId, bookingId: seat.row.booking.id },
    "party_door",
  );
  return key ? { door: seat.door, key } : null;
}

/** Named as staying on the lead's cancelled page; read from the seats, never the URL. Ordered as `issuePartySeatClaims`. */
export async function partySeatsKeptAfterLeadCancel(
  db: AppDb,
  input: { shopId: string; leadBookingId: string },
): Promise<string[]> {
  // Scoped to the lead's trip, as `cancelUnclaimedPartySeats` is.
  const [lead] = await db
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .where(and(eq(bookings.id, input.leadBookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!lead) return [];
  const rows = await db
    .select({
      fullName: peopleWithRemoved.fullName,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.partyLeadBookingId, input.leadBookingId),
        eq(bookings.tripId, lead.tripId),
        seatNotCancelled,
      ),
    )
    .orderBy(asc(bookings.createdAt), asc(peopleWithRemoved.fullName), asc(bookings.id));
  return rows.map((row) => seatName(row.fullName, row));
}
