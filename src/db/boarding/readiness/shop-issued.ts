import { and, eq, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
import type {
  Certification,
  CertificationAgency,
  DiveSpecialty,
  NitroxCertification,
  SpecialtyCertification,
} from "@/db/schema";
import { bookings, cards, certificationAgency, courses, people, trips } from "@/db/schema";
import { liveTrip } from "@/db/trips/trips-live";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { asLevelCard, asNitroxCard, asSpecialtyCard } from "@/lib/certifications/card-ledger";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { activeCertificationReviewerId } from "./certifications";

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
  return (certificationAgency.enumValues.find((value) => value === normalized) ??
    "other") as CertificationAgency;
}

export type NewShopIssuedCertification = {
  shopId: string;
  personId: string;
  /** The course session that earned this card. Must be a live course trip of this shop. */
  tripId: string;
  /**
   * Picked by the instructor at the moment of the tap, never derived from
   * `courses.minimumCertificationLevel` — that field is the course's
   * *prerequisite* ("what do you need to get in"), not its *outcome* ("what
   * do you get for finishing"). The outcome is `courses.certifies_level`,
   * which only pre-selects the roster's choice; the tap decides.
   * Deriving one from the other would silently mint an Advanced Open Water
   * graduate an Open Water card (`minimumCertificationLevel` on an AOW
   * session), or fail outright on an entry-level course, whose prerequisite
   * is null.
   */
  level: CertificationLevel;
  /** The instructor (or any active staff member — the same H-20260814-may-sight-card trust boundary `reviewCertification` uses) whose tap this is. */
  issuedByPersonId: string;
};

/**
 * **This shop's own instructor certifies a diver, from the course session's
 * own roster** — the one path from "this shop taught and ran
 * this course" to "this shop's booking gate stops treating its own graduate
 * like a stranger's."
 *
 * Lands `verified` immediately, with no card number required —
 * `cards.issuedByShopAt`'s doc comment carries the full reasoning
 * and the dive-domain-expert sign-off. A card number, when the agency's own
 * processing produces one, has no path back onto this row yet — this only
 * ever inserts, and today's other capture path (`createCertification`) only
 * ever inserts its own new row too, so a later-typed number lands as a
 * second, separate live card at the same level rather than completing this
 * one. Harmless for gating (either satisfies `validVerifiedCertification`)
 * but worth knowing before assuming this row grows a number in place.
 *
 * **Never automatic.** This is the only writer of `issuedByShopAt`, and it
 * is reached from exactly one place: an explicit per-student tap on that
 * session's own roster. A trip's status changing, a roll call closing, or
 * any other lifecycle event must never call this.
 *
 * Refuses (returns `null`) rather than throwing for every way the request
 * could be describing something other than what its own roster shows:
 * `issuedByPersonId` is not a live staff member of this shop, `tripId` does
 * not name a live course session of this shop, or `personId` does not hold a
 * live, non-cancelled booking on it. The last check is what ties this to the
 * *roster* rather than to any person id a caller might supply — the surface
 * this is reached from already only ever shows the tap beside a name on the
 * session's own list, and the write proves that rather than trusting it.
 * Also refuses a level the diver already holds a live `verified` card for
 * (any provenance) — a numberless row is invisible to the unique index that
 * would otherwise catch a repeat tap. That guard is a plain read inside the
 * same transaction as the write, serialized by locking the person's own row
 * `for("no key update")` first, which still conflicts with itself — without
 * it, two genuinely concurrent taps (a second tab, a retried submit over flaky
 * boat wifi) could both pass the check before either insert commits, since a
 * numberless row has no unique index to catch the duplicate the way every
 * other write to this table does.
 */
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
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip()))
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
  shopId: string,
  tripId: string,
  bookingId: string,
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
  level: NewShopIssuedCertification["level"],
): Promise<boolean> {
  const [existing] = await db
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.shopId, shopId),
        eq(cards.personId, personId),
        eq(cards.level, level),
        eq(cards.status, "verified"),
        isNull(cards.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(existing);
}

export async function issueShopCertification(
  db: AppDb,
  input: NewShopIssuedCertification,
): Promise<Certification | null> {
  const issuedByPersonId = await activeCertificationReviewerId(
    db,
    input.shopId,
    input.issuedByPersonId,
  );
  if (!issuedByPersonId) return null;
  return db.transaction(async (tx) => {
    // Locked first and held for the rest of this transaction: two concurrent
    // calls for the same person now serialize here, so the "already holds
    // this level" check below and the insert that follows it act as one
    // atomic unit rather than a race either could win.
    // `no key update`, as `recordSelfDeclaredCards` takes it: a booking insert
    // naming this diver holds a `KEY SHARE` here, and `update` would conflict.
    const [person] = await tx
      .select({ id: people.id })
      .from(people)
      // diveday:allow-deleted-people: tenant proof for a card write; a removed record keeps its cards and may be restored.
      .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
      .limit(1)
      .for("no key update");
    if (!person) return null;
    const [trip] = await tx
      .select({ id: trips.id, courseId: trips.courseId })
      .from(trips)
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
      .limit(1);
    if (!trip?.courseId) return null;
    const [course] = await tx
      .select({ agency: courses.agency, isIntroCourse: courses.isIntroCourse })
      .from(courses)
      .where(and(eq(courses.id, trip.courseId), eq(courses.shopId, input.shopId)))
      .limit(1);
    // An intro session issues no card, whatever level the caller names.
    if (!course || course.isIntroCourse) return null;
    const [booking] = await tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(
        and(
          eq(bookings.tripId, input.tripId),
          eq(bookings.personId, input.personId),
          eq(bookings.shopId, input.shopId),
          seatNotCancelled,
          // A student's seat: a passenger is never certified, and a seat held
          // over who is on it certifies nobody.
          eq(bookings.participantType, "diver"),
          isNull(bookings.identityUnconfirmedAt),
        ),
      )
      .limit(1);
    if (!booking) return null;
    // A numberless row is invisible to the unique index (CR-009's own "nulls
    // never collide" reasoning) — a second tap would otherwise mint a second
    // live row at the same level rather than refusing, unlike every other
    // path into this table. Checked by level alone, any provenance: re-issuing
    // a rung the diver already holds — verified, imported, or shop-issued
    // earlier — is redundant regardless of how the existing one arrived.
    const [existing] = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.shopId, input.shopId),
          eq(cards.personId, input.personId),
          eq(cards.level, input.level),
          eq(cards.status, "verified"),
          isNull(cards.deletedAt),
        ),
      )
      .limit(1);
    if (existing) return null;
    const now = nowDate();
    try {
      const [certification] = await tx
        .insert(cards)
        .values({
          kind: "level",
          shopId: input.shopId,
          personId: input.personId,
          agency: agencyFromCourseAgency(course.agency),
          level: input.level,
          identifier: null,
          status: "verified",
          issuedByShopAt: now,
          issuedFromTripId: input.tripId,
          issuedByPersonId,
          // The instructor's own tap is the review — see issuedByShopAt's doc
          // comment. Stamping these too is what makes "Certified by {name} on
          // {date}" (the same line every other verified card carries) true for
          // this one rather than blank.
          reviewedAt: now,
          reviewedByPersonId: issuedByPersonId,
        })
        .returning()
        .then((rows) => rows.map(asLevelCard));
      return certification ?? null;
    } catch (error) {
      if (isUniqueConstraintViolation(error)) return null;
      throw error;
    }
  });
}

/**
 * What a shop-issued **specialty or nitrox** card needs, beside the level
 * card's own {@link NewShopIssuedCertification}.
 *
 * No `identifier`, deliberately: the whole point is that the agency number has
 * not arrived yet. No `agency` either — it is read off the course the session
 * teaches, exactly as the level card's is, so an instructor cannot type one.
 */
export type NewShopIssuedSpecialty = {
  shopId: string;
  personId: string;
  /** The course session that earned this card. Must be a live course trip of this shop. */
  tripId: string;
  /** Which specialty this shop's class certifies. Chosen at the tap, never derived. */
  specialty: DiveSpecialty;
  /** The staff member whose tap this is — same H-20260814-may-sight-card trust boundary as `reviewCertification`. */
  issuedByPersonId: string;
};

/**
 * **This shop's own instructor records a specialty they just taught** — and the row lands
 * `pending`, clearing nothing.
 *
 * Why, at length: `docs/engineering/code-notes/db-boarding-readiness.md`, "issueShopSpecialtyCertification".
 */
export async function issueShopSpecialtyCertification(
  db: AppDb,
  input: NewShopIssuedSpecialty,
): Promise<SpecialtyCertification | null> {
  const issuedByPersonId = await activeCertificationReviewerId(
    db,
    input.shopId,
    input.issuedByPersonId,
  );
  if (!issuedByPersonId) return null;
  return db.transaction(async (tx) => {
    const context = await shopIssuedCourseContext(tx, input);
    if (!context) return null;
    // Any live row for this specialty, whatever its provenance or status:
    // re-issuing one the diver already has is redundant, and a second pending
    // row would give a staffer two identical things to confirm.
    const [existing] = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.kind, "specialty"),
          eq(cards.shopId, input.shopId),
          eq(cards.personId, input.personId),
          eq(cards.specialty, input.specialty),
          isNull(cards.deletedAt),
        ),
      )
      .limit(1);
    if (existing) return null;
    try {
      const [certification] = await tx
        .insert(cards)
        .values({
          kind: "specialty",
          shopId: input.shopId,
          personId: input.personId,
          agency: agencyFromCourseAgency(context.courseAgency),
          specialty: input.specialty,
          identifier: null,
          // **Not `verified`.** See this function's own doc comment; the
          // database's check constraint enforces the pairing from underneath,
          // so a future edit that flips this to `verified` fails the insert
          // rather than silently opening a depth gate.
          status: "pending",
          issuedByShopAt: nowDate(),
          issuedFromTripId: input.tripId,
          issuedByPersonId,
          // Deliberately **not** stamped `reviewedAt`/`reviewedByPersonId`,
          // unlike the level card's twin. Nobody has reviewed this; a staffer
          // still has to, and those columns are what "Confirmed by {name} on
          // {date}" reads from.
        })
        .returning()
        .then((rows) => rows.map(asSpecialtyCard));
      return certification ?? null;
    } catch (error) {
      if (isUniqueConstraintViolation(error)) return null;
      throw error;
    }
  });
}

/**
 * The nitrox twin of {@link issueShopSpecialtyCertification}, with the same
 * `pending` landing and for the sharper version of the same reason: a
 * `verified` nitrox card authorizes an enriched-air fill, and nothing an
 * instructor taps is a substitute for somebody reading a card.
 */
export async function issueShopNitroxCertification(
  db: AppDb,
  input: Omit<NewShopIssuedSpecialty, "specialty">,
): Promise<NitroxCertification | null> {
  const issuedByPersonId = await activeCertificationReviewerId(
    db,
    input.shopId,
    input.issuedByPersonId,
  );
  if (!issuedByPersonId) return null;
  return db.transaction(async (tx) => {
    const context = await shopIssuedCourseContext(tx, input);
    if (!context) return null;
    const [existing] = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.kind, "nitrox"),
          eq(cards.shopId, input.shopId),
          eq(cards.personId, input.personId),
          isNull(cards.deletedAt),
        ),
      )
      .limit(1);
    if (existing) return null;
    try {
      const [certification] = await tx
        .insert(cards)
        .values({
          kind: "nitrox",
          shopId: input.shopId,
          personId: input.personId,
          agency: agencyFromCourseAgency(context.courseAgency),
          identifier: null,
          status: "pending",
          issuedByShopAt: nowDate(),
          issuedFromTripId: input.tripId,
          issuedByPersonId,
        })
        .returning()
        .then((rows) => rows.map(asNitroxCard));
      return certification ?? null;
    } catch (error) {
      if (isUniqueConstraintViolation(error)) return null;
      throw error;
    }
  });
}

/**
 * The four facts a shop-issued card's write needs to establish, shared by the
 * specialty and nitrox paths so neither can drift from the other or from
 * `issueShopCertification`: the person is this shop's, the trip is a live
 * course session of this shop, the diver holds a live booking on it, and the
 * course names the agency the card will carry.
 *
 * The person row is locked and stays locked for the rest of the caller's
 * transaction, so two concurrent taps for the same diver serialize and the
 * "already holds this" check that follows acts as one atomic unit with its
 * insert rather than a race either could win. `for no key update`, as
 * `recordSelfDeclaredCards` takes it, so a foreign key naming the diver is
 * never queued behind it.
 */
async function shopIssuedCourseContext(
  tx: DbExecutor,
  input: { shopId: string; personId: string; tripId: string },
): Promise<{ courseAgency: string | null } | null> {
  const [person] = await tx
    .select({ id: people.id })
    .from(people)
    // diveday:allow-deleted-people: tenant proof for a card write; a removed record keeps its cards and may be restored.
    .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
    .limit(1)
    .for("no key update");
  if (!person) return null;
  const [trip] = await tx
    .select({ id: trips.id, courseId: trips.courseId })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
    .limit(1);
  if (!trip?.courseId) return null;
  const [course] = await tx
    .select({ agency: courses.agency })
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
  return { courseAgency: course.agency };
}
