import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import { recordSelfDeclaredCards } from "@/db/certifications/self-declared-cards";
import type { AppDb, DbExecutor } from "@/db/client";
import { findOrCreatePerson } from "@/db/people/people";
import {
  bookings,
  includingRemoved,
  interests,
  people,
  peopleWithRemoved,
  personRoles,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import {
  seatHeld,
  seatNotCancelled,
  sellableCapacity,
  takenSeatCounts,
} from "@/db/trips/trips-queries";
import { rowCanBeReactivated } from "@/lib/boarding/no-show";
import type { DateRequestOutcome } from "@/lib/bookings/date-requests";
import { seatRefusal } from "@/lib/bookings/participant-types";
import type { DiveDeclaration } from "@/lib/certifications/dive-declaration";
import { type Email, toEmail, toEmailOrNull } from "@/lib/people/email";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { courseRatioRefusal } from "@/lib/training/course-admission";
import type { CourseInquiryExperience } from "@/lib/training/course-inquiry";
import { hasSailed, MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import { courseStudentSeatCap } from "./bookings";
import { lockDateRequestOffer, recordDateRequestOfferBooking } from "./date-request-offer-bookings";

/** Who wants in (ADR 20261017-one-interest-with-a-scope): an interest reserves nothing, and `bookings.ts` never reads it. */

export type DepartureAsk = {
  shopId: string;
  tripId: string;
  fullName: string;
  email: string;
  phone?: string;
  /** Self-declared on the person (`recordSelfDeclaredCards`); never gates the join (ADR 20260813-wait-list-is-a-lead-list). */
  declaration?: DiveDeclaration;
  /** Seats waited for, the joiner included; one when absent. */
  partySize?: number;
};

export type DepartureAskOutcome =
  | { ok: true; interestId: string; personName: string }
  | {
      ok: false;
      reason: "trip_unavailable" | "trip_available" | "already_booked" | "already_waitlisted";
      interestId?: string;
      personName?: string;
    };

const NEVER_INVITED = { askedBy: "diver", offeredAt: null, emailedAt: null } as const;

/**
 * Join a full trip's wait list: no seat reserved, no right to the next one (ADR 20260813-wait-list-is-a-lead-list).
 * Uses the booking door's trip lock and counts, so "join" and "book" agree (ADR 20261017-one-interest-with-a-scope).
 */
export async function askForDeparture(db: AppDb, req: DepartureAsk): Promise<DepartureAskOutcome> {
  const email = toEmail(req.email);
  const fullName = req.fullName.trim();
  const askedParty = Math.min(
    MAX_PUBLIC_PARTY_SIZE,
    Math.max(1, Math.trunc(req.partySize ?? 1) || 1),
  );

  return db.transaction(async (tx): Promise<DepartureAskOutcome> => {
    const locked = await lockFullDeparture(tx, req.shopId, req.tripId, askedParty);
    if (!locked.ok) return locked;
    const { trip, partySize } = locked;

    const { person, nameMatches } = await findOrCreatePerson(tx, {
      shopId: req.shopId,
      fullName,
      email,
      phone: req.phone,
      origin: "waitlist",
    });

    const [booking] = await tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.tripId, trip.id), eq(bookings.personId, person.id), seatNotCancelled))
      .limit(1);
    if (booking) return { ok: false, reason: "already_booked" };

    // After the refusals; a repeat joiner lands here to update. Only when `nameMatches`: an unauthenticated
    // form must not write cert data onto a possibly different person (H-20260724-one-person-per-email).
    if (nameMatches) {
      await recordSelfDeclaredCards(tx, {
        shopId: req.shopId,
        personId: person.id,
        level: req.declaration?.level,
        agency: req.declaration?.agency,
        identifier: req.declaration?.identifier,
        noCertification: req.declaration?.noCertification,
        nitrox: req.declaration?.nitrox,
      });
    }

    // One row per person per departure: a diver the shop already invited cold
    // is on the list now, and the row is theirs (they asked).
    const [existing] = await tx
      .select()
      .from(interests)
      .where(
        and(
          eq(interests.scope, "departure"),
          eq(interests.tripId, trip.id),
          eq(interests.personId, person.id),
        ),
      )
      .limit(1);
    if (existing) {
      // Re-asking updates party size or claims a cold invitation, only under the diver's own name.
      if (nameMatches) {
        await tx
          .update(interests)
          .set({ partySize, ...NEVER_INVITED })
          .where(and(eq(interests.id, existing.id), eq(interests.shopId, req.shopId)));
      }
      return {
        ok: false,
        reason: "already_waitlisted",
        interestId: existing.id,
        personName: person.fullName,
      };
    }

    const [interest] = await tx
      .insert(interests)
      .values({
        shopId: req.shopId,
        scope: "departure",
        askedBy: "diver",
        tripId: trip.id,
        personId: person.id,
        partySize,
      })
      .returning();
    if (!interest) throw new Error("askForDeparture: interest insert returned no row");
    return { ok: true, interestId: interest.id, personName: person.fullName };
  });
}

/** The desk wait-lists a diver on file (`askedBy: "diver"`), no declaration; `not_found` for another shop's. */
export async function askForDepartureAsKnownDiver(
  db: AppDb,
  req: { shopId: string; tripId: string; personId: string },
): Promise<DepartureAskOutcome | { ok: false; reason: "not_found" }> {
  return db.transaction(async (tx) => {
    const locked = await lockFullDeparture(tx, req.shopId, req.tripId, 1);
    if (!locked.ok) return locked;
    const { trip } = locked;

    const [person] = await tx
      .select({ id: people.id, fullName: people.fullName })
      .from(people)
      .innerJoin(personRoles, eq(personRoles.personId, people.id))
      .where(
        and(
          eq(people.id, req.personId),
          eq(people.shopId, req.shopId),
          eq(personRoles.role, "diver"),
        ),
      )
      .limit(1);
    if (!person) return { ok: false as const, reason: "not_found" as const };

    const [booking] = await tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.tripId, trip.id), eq(bookings.personId, person.id), seatNotCancelled))
      .limit(1);
    if (booking) return { ok: false as const, reason: "already_booked" as const };

    const [existing] = await tx
      .select({ id: interests.id })
      .from(interests)
      .where(
        and(
          eq(interests.scope, "departure"),
          eq(interests.tripId, trip.id),
          eq(interests.personId, person.id),
        ),
      )
      .limit(1);
    if (existing) {
      await tx
        .update(interests)
        .set(NEVER_INVITED)
        .where(and(eq(interests.id, existing.id), eq(interests.shopId, req.shopId)));
      return {
        ok: false as const,
        reason: "already_waitlisted" as const,
        interestId: existing.id,
        personName: person.fullName,
      };
    }

    const [interest] = await tx
      .insert(interests)
      .values({
        shopId: req.shopId,
        scope: "departure",
        askedBy: "diver",
        tripId: trip.id,
        personId: person.id,
        partySize: 1,
      })
      .returning({ id: interests.id });
    if (!interest) throw new Error("askForDepartureAsKnownDiver: interest insert returned no row");
    return { ok: true as const, interestId: interest.id, personName: person.fullName };
  });
}

/** The departure, locked, when full for `askedParty`; both wait-list writers share this decision. */
async function lockFullDeparture(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  askedParty: number,
): Promise<
  | { ok: true; trip: typeof tripsWithDeleted.$inferSelect; partySize: number }
  | { ok: false; reason: "trip_unavailable" | "trip_available" }
> {
  // The booking door's trip lock, so a join cannot race a booking.
  const [trip] = await tx
    .select()
    .from(tripsWithDeleted)
    // A rehearsal has no wait list (ADR 20261012-rehearsal-departures).
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
        notRehearsal(tripsWithDeleted),
      ),
    )
    .limit(1)
    .for("update");
  if (trip?.status !== "scheduled" || hasSailed(trip.startsAt, nowDate())) {
    return { ok: false, reason: "trip_unavailable" };
  }
  // A wait-list party is clipped to the same passenger places the booking
  // gate can sell after assigned crew reserves their boat places.
  const capacity = await sellableCapacity(tx, trip.id, trip);
  const partySize = Math.max(1, Math.min(askedParty, capacity));

  // Seats taken, as `createBookingRecord` sells: free diver seats answer `trip_available`
  // (ADR 20261007-participant-types). A party waits until the whole party fits (ADR 20260719-trip-waitlist).
  const held = await takenSeatCounts(tx, shopId, trip.id, nowDate());
  const withParty = { aboard: held.aboard + partySize - 1, divers: held.divers + partySize - 1 };
  // A course session also seats its students at the crew's ratio, as the
  // sale and the roll measure it: full at the ratio is full.
  const ratioCap = await courseStudentSeatCap(tx, trip);
  if (
    seatRefusal("diver", { ...trip, capacity }, withParty) === null &&
    courseRatioRefusal(withParty.divers, ratioCap) === null
  ) {
    return { ok: false, reason: "trip_available" };
  }
  // The wait list is a Features switch, asked after the seat question; existing interests stay.
  const [shop] = await tx
    .select({ on: shops.waitlistEnabled })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!shop?.on) return { ok: false, reason: "trip_unavailable" };
  return { ok: true, trip, partySize };
}

/** The people columns an interest row renders: a name and the address an offer goes to. */
const interestPerson = {
  id: peopleWithRemoved.id,
  fullName: peopleWithRemoved.fullName,
  email: peopleWithRemoved.email,
};

/** Departure interests on one trip in ask order, shop-scoped; `person` is null for snapshot rows. */
export async function listDepartureInterests(db: AppDb, shopId: string, tripId: string) {
  return db
    .select({ interest: interests, person: interestPerson })
    .from(interests)
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, interests.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(
      and(
        eq(interests.scope, "departure"),
        eq(interests.shopId, shopId),
        eq(interests.tripId, tripId),
      ),
    )
    .orderBy(asc(interests.askedAt), asc(peopleWithRemoved.fullName), asc(interests.id));
}

export type DepartureInterestRow = Awaited<ReturnType<typeof listDepartureInterests>>[number];

/** A real interest for a confirmation page, scoped to shop, trip and departure scope. */
export async function getDepartureInterestForTrip(
  db: AppDb,
  { shopId, tripId, interestId }: { shopId: string; tripId: string; interestId: string },
) {
  const [row] = await db
    .select({ interest: interests, person: peopleWithRemoved })
    .from(interests)
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, interests.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(
      and(
        eq(interests.id, interestId),
        eq(interests.scope, "departure"),
        eq(interests.tripId, tripId),
        eq(interests.shopId, shopId),
      ),
    )
    .limit(1);
  return row ?? null;
}

type StaffDepartureInterest = {
  shopId: string;
  tripId: string;
  personId: string;
  createdByPersonId: string;
  partySize?: number;
};

/** A shop-asked departure interest for a diver on file; one row per person per departure. Null when not this shop's. */
export async function ensureDepartureInterest(
  tx: DbExecutor,
  input: StaffDepartureInterest,
): Promise<{ interestId: string; created: boolean } | null> {
  const [trip] = await tx
    .select({ id: trips.id, startsAt: trips.startsAt })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), notRehearsal(trips)))
    .limit(1);
  if (!trip) return null;

  const [author] = await tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, input.createdByPersonId), eq(people.shopId, input.shopId)))
    .limit(1);
  if (!author) return null;

  const [person] = await tx
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.id, input.personId),
        eq(people.shopId, input.shopId),
        eq(personRoles.role, "diver"),
      ),
    )
    .limit(1);
  if (!person) return null;

  const [booking] = await tx
    .select({ status: bookings.status })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        eq(bookings.personId, input.personId),
      ),
    )
    .limit(1);
  if (booking && !rowCanBeReactivated(booking.status, trip.startsAt)) return null;

  const [inserted] = await tx
    .insert(interests)
    .values({
      shopId: input.shopId,
      scope: "departure",
      askedBy: "shop",
      tripId: input.tripId,
      personId: input.personId,
      createdByPersonId: input.createdByPersonId,
      partySize: input.partySize ?? 1,
    })
    .onConflictDoNothing()
    .returning({ id: interests.id });
  if (inserted) return { interestId: inserted.id, created: true };

  const [standing] = await tx
    .select({ id: interests.id })
    .from(interests)
    .where(
      and(
        eq(interests.scope, "departure"),
        eq(interests.shopId, input.shopId),
        eq(interests.tripId, input.tripId),
        eq(interests.personId, input.personId),
      ),
    )
    .limit(1);
  return standing ? { interestId: standing.id, created: false } : null;
}

/** Normalizes an optional free-text field to trimmed text or null, never an empty string. */
function normalizeOptional(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * The live diver holding exactly this address (case-insensitive, never phone or fuzzy), so erasure never follows
 * a shared number. `people_shop_email_unique` allows at most one; deleted rows are excluded.
 */
async function livePersonIdForEmail(
  db: DbExecutor,
  shopId: string,
  email: Email,
): Promise<string | null> {
  const [match] = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.shopId, shopId), eq(people.email, email)))
    .limit(1);
  return match?.id ?? null;
}

export type DateAsk = {
  shopId: string;
  /** Null for an ordinary dive request, which names `interest` instead. */
  courseId?: string | null;
  /** What a dive request is about; required when there is no course. */
  interest?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  experienceLevel?: CourseInquiryExperience | null;
  timing?: string | null;
  preferredDate?: CalendarDate | null;
  alternateDate?: CalendarDate | null;
  dateFlexible?: boolean;
  /** The asker and whoever dives with them; clamped to the column's 1 to 20. */
  partySize?: number | null;
  message?: string | null;
  /** The staffer who wrote down a phone call; absent for the diver's own form. */
  createdByPersonId?: string | null;
  /** A boat for the asker's own group; never for a course. */
  charter?: boolean;
};

/**
 * A `date` interest, insert-only. No person row from an unauthenticated form (H-20260724-one-person-per-email);
 * a live diver's matching email links `person_id` as erasure's handle (ADR 20260802-diver-data-erasure).
 * `courseId` and `shopId` come from the URL, never the caller.
 */
export async function askForDate(
  db: DbExecutor,
  input: DateAsk,
): Promise<{ id: string; askedAt: Date }> {
  const email = toEmailOrNull(input.email);
  const courseId = input.courseId ?? null;
  const interest = normalizeOptional(input.interest);
  // Also a check constraint and an action check; this layer must not depend on either.
  if (!courseId && !interest) {
    throw new Error("askForDate: a request names either a course or an interest");
  }
  const personId = email ? await livePersonIdForEmail(db, input.shopId, email) : null;
  const partySize =
    input.partySize == null ? null : Math.min(20, Math.max(1, Math.trunc(input.partySize) || 1));
  const [inserted] = await db
    .insert(interests)
    .values({
      shopId: input.shopId,
      scope: "date",
      askedBy: "diver",
      courseId,
      interest,
      personId,
      name: normalizeOptional(input.name),
      email,
      phone: normalizeOptional(input.phone),
      experienceLevel: input.experienceLevel ?? null,
      timing: normalizeOptional(input.timing),
      preferredDate: input.preferredDate ?? null,
      alternateDate: input.alternateDate ?? null,
      dateFlexible: input.dateFlexible ?? false,
      partySize,
      message: normalizeOptional(input.message),
      createdByPersonId: input.createdByPersonId ?? null,
      charter: Boolean(input.charter) && !courseId,
    })
    .returning({ id: interests.id, askedAt: interests.askedAt });
  if (!inserted) throw new Error("askForDate: insert returned no row");
  return inserted;
}

/**
 * Close a date interest (`booked` or `done`) or reopen it (null), shop-scoped; the first close stands. Never closes
 * its departure children. Returns whether a row changed.
 */
export async function setDateInterestOutcome(
  db: DbExecutor,
  input: {
    shopId: string;
    interestId: string;
    /** `replied` is written only by `sendInterestReply`, with the reply it records. */
    outcome: Exclude<DateRequestOutcome, "replied"> | null;
    now: Date;
  },
): Promise<boolean> {
  const scope = and(
    eq(interests.id, input.interestId),
    eq(interests.shopId, input.shopId),
    eq(interests.scope, "date"),
  );
  const rows = await db
    .update(interests)
    .set(
      input.outcome
        ? { closedAt: input.now, closedAs: input.outcome }
        : { closedAt: null, closedAs: null },
    )
    .where(input.outcome === "booked" ? and(scope, isNull(interests.closedAt)) : scope)
    .returning({ id: interests.id });
  return rows.length > 0;
}

/** Link one seated booking to an offered departure child; the request row serializes its offers. */
export async function associateDateRequestOfferBooking(
  db: AppDb,
  input: { shopId: string; tripId: string; requestId: string; bookingId: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const offer = await lockDateRequestOffer(tx, {
      shopId: input.shopId,
      tripId: input.tripId,
      requestId: input.requestId,
      excludeBookingId: input.bookingId,
      newLink: true,
    });
    if (typeof offer === "string") return false;

    const [booking] = await lockSeatRows(
      tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, input.tripId),
            seatHeld,
          ),
        ),
    );
    if (!booking) return false;
    return recordDateRequestOfferBooking(tx, {
      shopId: input.shopId,
      offerId: offer.offerId,
      bookingId: input.bookingId,
      partySize: offer.partySize,
    });
  });
}

/** Whether any of these date interests asked for the whole boat (glossary "Charter inquiry"). */
export async function dateInterestsAskForCharter(
  db: AppDb,
  shopId: string,
  interestIds: readonly string[],
): Promise<boolean> {
  if (interestIds.length === 0) return false;
  const [row] = await db
    .select({ id: interests.id })
    .from(interests)
    .where(
      and(
        eq(interests.shopId, shopId),
        eq(interests.scope, "date"),
        eq(interests.charter, true),
        inArray(interests.id, [...interestIds]),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Attach date interests to a new departure as children (`asked_by = 'diver'`, unoffered), copying the snapshot,
 * never the person link. Idempotent via the `(trip, parent)` index; a rehearsal gets none. Returns rows written.
 */
export async function attachDateInterestsToDeparture(
  db: DbExecutor,
  input: { shopId: string; tripId: string; interestIds: string[]; createdByPersonId: string },
): Promise<number> {
  const interestIds = [...new Set(input.interestIds)];
  if (interestIds.length === 0) return 0;

  return db.transaction(async (tx) => {
    const [trip] = await tx
      .select({ id: trips.id })
      .from(trips)
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), notRehearsal(trips)))
      .limit(1);
    if (!trip) return 0;

    const [author] = await tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.id, input.createdByPersonId), eq(people.shopId, input.shopId)))
      .limit(1);
    if (!author) return 0;

    const parents = await tx
      .select()
      .from(interests)
      .where(
        and(
          eq(interests.shopId, input.shopId),
          eq(interests.scope, "date"),
          inArray(interests.id, interestIds),
        ),
      );
    if (parents.length === 0) return 0;

    const inserted = await tx
      .insert(interests)
      .values(
        parents.map((parent) => ({
          shopId: input.shopId,
          scope: "departure" as const,
          askedBy: "diver" as const,
          tripId: input.tripId,
          parentInterestId: parent.id,
          // Never the parent's person link (H-20260724-one-person-per-email): erasure blanks the child via its parent.
          personId: null,
          name: parent.name,
          email: parent.email,
          phone: parent.phone,
          partySize: Math.min(20, Math.max(1, parent.partySize ?? 1)),
          askedAt: parent.askedAt,
          createdByPersonId: input.createdByPersonId,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: interests.id });
    return inserted.length;
  });
}
