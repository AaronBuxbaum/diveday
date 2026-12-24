import { and, eq, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
import type { CertificationAgency } from "@/db/schema";
import {
  bookings,
  cards,
  certificationAgency,
  courses,
  includingRemoved,
  peopleWithRemoved,
  trips,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { isOneOf } from "@/lib/platform/is-one-of";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { CARD_RULES, type CardKind, type CardOfKind } from "./card-rules";
import { activeCertificationReviewerId, type CardSubject, subjectColumns } from "./certifications";

/**
 * `courses.agency` is shop-typed free text (`normalizeAgency` in
 * src/lib/training/course-ratios.ts is its lowercase/trim twin for ratio matching);
 * `cards.agency` is the fixed enum every readiness gate reads. A
 * shop that typed "PADI ", a typo, or an agency DiveDay's enum does not carry
 * (SEI, for one) must still get a real row rather than an uncaught cast
 * failure — `other` is the enum's own bucket for exactly this (see its
 * "Other agency" glossary entry), and the roster still shows the shop's own
 * spelling in `courses.agency` itself.
 */
function agencyFromCourseAgency(courseAgency: string | null): CertificationAgency {
  // A course with no stated agency yields "other", the same answer an
  // unrecognised one gets — never a throw, and never a guess at PADI.
  const normalized = (courseAgency ?? "").trim().toLowerCase();
  return isOneOf(certificationAgency.enumValues, normalized) ? normalized : "other";
}

/**
 * Whether a trip's course can certify anyone: `not_a_certifying_course` for a
 * live course session whose course is an intro (a DSD, a Try Scuba, a
 * refresher), which issues no card. Shop-scoped like every read here; a trip
 * that is not a live course session of this shop answers `unknown` and is
 * left to the writers' own refusals.
 */
export async function courseCertifiesOnTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<"certifies" | "not_a_certifying_course" | "unknown"> {
  if (!isUuid(tripId)) return "unknown";
  const [row] = await db
    .select({ isIntroCourse: courses.isIntroCourse })
    .from(trips)
    .innerJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, trips.shopId)))
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  if (!row) return "unknown";
  return row.isIntroCourse ? "not_a_certifying_course" : "certifies";
}

/**
 * **The student this seat holds**, or null: the
 * person on a live diver's seat of this shop's session, whose identity is not
 * held (H-20260724-one-person-per-email). A snorkeler or a rider on a course session is a passenger, and
 * the session's roster never certifies one. The roster's Certify reads the
 * person from here, never from what the form posted.
 */
export async function studentOnSeat(
  db: DbExecutor,
  { shopId, tripId, bookingId }: { shopId: string; tripId: string; bookingId: string },
): Promise<string | null> {
  if (!isUuid(bookingId) || !isUuid(tripId) || !isUuid(shopId)) return null;
  const [row] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(
      and(
        eq(bookings.id, bookingId),
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatNotCancelled,
        eq(bookings.participantType, "diver"),
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .limit(1);
  return row?.personId ?? null;
}

/**
 * Whether this diver already holds a verified card at this level, so a second
 * Certify tap can say "already" rather than that nothing saved.
 */
export async function holdsVerifiedLevel(
  db: DbExecutor,
  shopId: string,
  personId: string,
  level: CertificationLevel,
): Promise<boolean> {
  const [existing] = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(sameCard({ kind: "level", level, shopId, personId }), eq(cards.status, "verified")))
    .limit(1);
  return Boolean(existing);
}

/** The live cards of one kind that certify the same thing, at this shop, for this diver. */
function sameCard(input: CardSubject & { shopId: string; personId: string }) {
  return and(
    eq(cards.kind, input.kind),
    eq(cards.shopId, input.shopId),
    eq(cards.personId, input.personId),
    isNull(cards.deletedAt),
    input.kind === "level" ? eq(cards.level, input.level) : undefined,
    input.kind === "specialty" ? eq(cards.specialty, input.specialty) : undefined,
  );
}

/**
 * **This shop's own instructor certifies a diver, from the course session's own roster.** A level
 * card lands `verified`: the instructor is the evidence
 * (ADR 20260824-shop-issued-certification-is-verified). A specialty or nitrox card lands `pending`
 * and clears nothing until a staffer reads the plastic.
 *
 * Why, at length: `docs/engineering/code-notes/db-boarding-readiness.md`, "issueShopCard".
 *
 * **Never automatic.** This is the only writer of `issuedByShopAt`, reached from one explicit
 * per-student tap on that session's roster, never from a trip's status or a roll call closing.
 *
 * `null` on every refusal: the issuer is not live staff here, the trip is not a live course session
 * of this shop, the person holds no diver's seat on it, or they already hold this card.
 */
export async function issueShopCard<K extends CardKind>(
  db: AppDb,
  input: CardSubject & {
    kind: K;
    shopId: string;
    personId: string;
    /** The course session that earned this card. */
    tripId: string;
    /** The staff member whose tap this is (H-20260814-may-sight-card). */
    issuedByPersonId: string;
  },
): Promise<CardOfKind[K] | null> {
  const rule = CARD_RULES[input.kind];
  const issuedByPersonId = await activeCertificationReviewerId(
    db,
    input.shopId,
    input.issuedByPersonId,
  );
  if (!issuedByPersonId) return null;
  return db.transaction(async (tx) => {
    const course = await shopIssuedCourse(tx, input);
    if (!course || (course.isIntroCourse && rule.issueRefusesIntroCourse)) return null;
    // A numberless row is invisible to the unique index, so nothing else would
    // stop a second tap minting a second live row.
    const [existing] = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(sameCard(input), rule.issuesOverPending ? eq(cards.status, "verified") : undefined),
      )
      .limit(1);
    if (existing) return null;
    const now = nowDate();
    try {
      const [row] = await tx
        .insert(cards)
        .values({
          ...subjectColumns(input),
          shopId: input.shopId,
          personId: input.personId,
          agency: agencyFromCourseAgency(course.agency),
          identifier: null,
          status: rule.issuedStatus,
          issuedByShopAt: now,
          issuedFromTripId: input.tripId,
          issuedByPersonId,
          // "Certified by {name} on {date}" reads these, so a pending card has none.
          ...(rule.issuedStatus === "verified"
            ? { reviewedAt: now, reviewedByPersonId: issuedByPersonId }
            : undefined),
        })
        .returning();
      return row ? rule.asCard(row) : null; // mutation-ok: an insert returns its row or throws
    } catch (error) {
      if (isUniqueConstraintViolation(error)) return null;
      throw error;
    }
  });
}

/**
 * The course a live session of this shop teaches, when this person holds a live diver's seat on it:
 * the write proves the roster rather than trusting it.
 *
 * The person row is locked and stays locked for the rest of the caller's
 * transaction, so two concurrent taps for the same diver serialize and the
 * "already holds this" check that follows acts as one atomic unit with its
 * insert rather than a race either could win. `for no key update`, as
 * `recordSelfDeclaredCards` takes it, so a foreign key naming the diver is
 * never queued behind it.
 */
async function shopIssuedCourse(
  tx: DbExecutor,
  input: { shopId: string; personId: string; tripId: string },
): Promise<{ agency: string | null; isIntroCourse: boolean } | null> {
  const [person] = await tx
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .limit(1)
    .for("no key update");
  if (!person) return null;
  const [trip] = await tx
    .select({ id: trips.id, courseId: trips.courseId })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (!trip?.courseId) return null;
  const [course] = await tx
    .select({ agency: courses.agency, isIntroCourse: courses.isIntroCourse })
    .from(courses)
    .where(and(eq(courses.id, trip.courseId), eq(courses.shopId, input.shopId)))
    .limit(1);
  if (!course) return null;
  const [booking] = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.tripId, input.tripId),
        eq(bookings.personId, input.personId),
        eq(bookings.shopId, input.shopId),
        seatNotCancelled,
        eq(bookings.participantType, "diver"),
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .limit(1);
  if (!booking) return null;
  return course;
}
