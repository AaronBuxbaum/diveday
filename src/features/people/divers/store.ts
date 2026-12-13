import type { BookableDiver, SimilarDiver } from "@/lib/people/diver-choice-types";

export type { BookableDiver, SimilarDiver } from "@/lib/people/diver-choice-types";

import {
  and,
  asc,
  count,
  desc,
  eq,
  getViewSelectedFields,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { revokePersonCapabilities } from "@/db/accounts/capabilities";
import { listAfterDiveRollCallByTrip, listDepartureRollCallByTrip } from "@/db/boarding/manifests";
import type { AppDb, DbExecutor } from "@/db/client";
import { listOrdersForPerson } from "@/db/money/orders";
import { listPersonBookingPayments } from "@/db/money/payments";
import { contactReplaced, revokeLinksSentToOldContact } from "@/db/people/contact-change";
import { createPerson } from "@/db/people/people";
import { storedPhone } from "@/db/people/person-phone";
import { personSearchMatch } from "@/db/people/person-search";
import { recordDiverActivity } from "@/db/platform/operations";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
import {
  bookings,
  cards,
  courses,
  includingDeleted,
  includingRemoved,
  type Person,
  people,
  peopleWithRemoved,
  personRoles,
  priorVisits,
  rentalFitProfiles,
  shops,
  tripReviews,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { diveDay, numberedDiveDay } from "@/db/trips/dive-days";
import { seatNotCancelled } from "@/db/trips/trips";
import { personSealFailed } from "@/db/waivers/waiver-seal-checks";
import {
  earlierReferralForOpenHold,
  getCurrentWaiverGeneration,
  getDiverMedicalFormForHold,
  getDiverWaiverChannelStates,
  getDiverWaiverRequestStatus,
  listSignedWaiversByPerson,
} from "@/db/waivers/waivers";
import { friendsBroughtBy } from "@/features/bookings/buddy-referrals";
import { releaseHelpRequestsOfPerson } from "@/features/messages/help-requests";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { personPurposesThatMerge } from "@/lib/accounts/capabilities";
import { asLevelCard, asNitroxCard, asSpecialtyCard } from "@/lib/certifications/card-ledger";
import { minorDeclaredOnLiveUpcomingSeat } from "@/lib/people/guardian";
import {
  DID_NOT_HAPPEN_PATTERN,
  LAPSED_REGULAR_MIN_DAYS,
  lapsedRegularCutoff,
} from "@/lib/people/prior-visits";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";
import { shopWaiverStanding, waiverClockInstant } from "@/lib/waivers/waivers";

/**
 * The live person in this shop who owns an email, or null. The email is the
 * identity key (people_shop_email_unique), so this is how a caller that was
 * refused a second row finds the first: matched case-insensitively against
 * the stored lower-case form, and never a removed person.
 */
export async function findLiveDiverIdByEmail(
  db: AppDb,
  shopId: string,
  email: string,
): Promise<string | null> {
  const key = email.trim().toLowerCase();
  if (!key) return null;
  const [row] = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.shopId, shopId), eq(people.email, key)))
    .limit(1);
  return row?.id ?? null;
}

export type NewDiver = {
  shopId: string;
  /** Contact-only intake may fill the display name from email or phone. */
  fullName?: string;
  email?: string;
  phone?: string;
};

/**
 * Create a reusable shop person without requiring a booking first. Returns
 * null both for the ordinary "someone with this email already exists" case
 * and for the race where a concurrent write (a booking, a wait-list join, an
 * import row) claims the same email between the check and this insert
 * (people_shop_email_unique, CR-008) — either way, staff must go find and
 * reuse the existing diver rather than getting a second row silently split
 * off from the first's history.
 */
export async function createDiver(db: AppDb, input: NewDiver) {
  const email = input.email?.trim().toLowerCase() || null;
  const typed = input.phone?.trim() || null;
  const phone = await storedPhone(db, input.shopId, typed);
  // The display-name fallback keeps what the staffer typed rather than the
  // stored form: a person whose only name is their number reads better as
  // "+1 305 555 0110" than as "+13055550110", and the name is not a key.
  const fullName = input.fullName?.trim() || email || typed || "Unnamed diver";
  if (email && (await findLiveDiverIdByEmail(db, input.shopId, email))) return null;

  try {
    return await db.transaction(async (tx) => {
      return await createPerson(tx, {
        shopId: input.shopId,
        fullName,
        email,
        phone,
        origin: "counter",
      });
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) return null;
    throw error;
  }
}

/**
 * What a contact-details save came to. `not_found` is a record this shop
 * cannot edit (removed, merged away, or another shop's); `email_in_use` an
 * address another live diver holds; `age_unstated` a stored date of birth
 * emptied without "They're 18 or older"; `date_of_birth_required`
 * a stored date emptied while the diver holds a seat on a course with a
 * minimum age, where no answer stands in for the date. `adultAnswerUnused` is
 * a save that kept "They're 18 or older" off the record because a date of
 * birth is on file, which the staffer is told.
 */
export type UpdateDiverResult =
  | { ok: true; person: Person; adultAnswerUnused: boolean }
  | {
      ok: false;
      reason: "not_found" | "email_in_use" | "age_unstated" | "date_of_birth_required";
    };

/**
 * Whether this diver holds a seat on a departure, not yet over, whose course
 * has a minimum age: the gate that reads the date of birth itself.
 */
async function holdsAgeGatedSeat(db: DbExecutor, shopId: string, personId: string) {
  const [seat] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(courses, eq(courses.id, trips.courseId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.personId, personId),
        seatNotCancelled,
        eq(trips.shopId, shopId),
        gte(trips.endsAt, nowDate()),
        eq(courses.shopId, shopId),
        isNotNull(courses.minimumAge),
      ),
    )
    .limit(1);
  return Boolean(seat);
}

export async function editDiver(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    fullName: string;
    email?: string;
    phone?: string;
    diveInsurance?: string;
    /** Date-only "YYYY-MM-DD", or "" to clear. Undefined leaves it untouched. */
    dateOfBirth?: string;
    /**
     * The staffer who ticked "They're 18 or older" in this save. Read only
     * when the save empties a stored date of birth, which it must accompany.
     */
    adultAttestedByPersonId?: string;
    /**
     * Staff-entered directly on the diver record. Undefined leaves it
     * untouched; "" clears it — unlike `recordBookingEmergencyContact`'s
     * blanks-never-overwrite rule for the diver-facing capture on /ready and
     * /waivers, a staffer correcting a wrong entry here must be able to blank it.
     */
    emergencyContactName?: string;
    emergencyContactPhone?: string;
  },
): Promise<UpdateDiverResult> {
  const email = input.email?.trim().toLowerCase() || null;
  if (email) {
    const [existing] = await db
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.shopId, input.shopId),
          eq(people.email, email),
          ne(people.id, input.personId),
        ),
      )
      .limit(1);
    if (existing) return { ok: false, reason: "email_in_use" };
  }
  const phone = await storedPhone(db, input.shopId, input.phone?.trim() || null);
  const dateOfBirth =
    input.dateOfBirth === undefined ? undefined : input.dateOfBirth.trim() || null;
  try {
    return await db.transaction(async (tx): Promise<UpdateDiverResult> => {
      const editable = and(
        eq(peopleWithRemoved.id, input.personId),
        eq(peopleWithRemoved.shopId, input.shopId),
        isNull(peopleWithRemoved.mergedIntoPersonId),
      );
      // Locked, so the date this reads is the one the write replaces.
      const [current] = await tx
        .select({
          dateOfBirth: peopleWithRemoved.dateOfBirth,
          email: peopleWithRemoved.email,
          phone: peopleWithRemoved.phone,
        })
        .from(peopleWithRemoved)
        .where(and(editable, isNull(peopleWithRemoved.deletedAt)))
        .limit(1)
        .for("no key update");
      if (!current) return { ok: false, reason: "not_found" };
      // **Emptying a date asks for an age**. With neither a date nor an
      // answer, the guardian rule and
      // the minimum-age gate fail open and read the diver as an adult, so a
      // known minor would become one by a blanked field. The answer is filed
      // with its staffer, as the held-seat split files it (H-20261007-held-seat-split-into).
      const clearing = dateOfBirth === null && current.dateOfBirth !== null;
      if (clearing && (await holdsAgeGatedSeat(tx, input.shopId, input.personId))) {
        // A course with a minimum age measures the date itself, which the
        // split asks for too (H-20261007-held-seat-split-into): no answer stands in for it there.
        return { ok: false, reason: "date_of_birth_required" };
      }
      if (clearing && !input.adultAttestedByPersonId) return { ok: false, reason: "age_unstated" };
      // The answer overrides the date it clears, which may have said the
      // diver was a minor, so who gave it goes on the diver's trail too: a
      // date typed later empties the answer columns below, never the trail
      //. No line, no clear: an answer from a
      // staffer no longer on the record is not one.
      if (
        clearing &&
        input.adultAttestedByPersonId &&
        !(await recordDiverActivity(tx, {
          shopId: input.shopId,
          personId: input.personId,
          actorPersonId: input.adultAttestedByPersonId,
          code: "date_of_birth_cleared_as_adult",
        }))
      ) {
        return { ok: false, reason: "age_unstated" };
      }
      const [person] = await tx
        .update(peopleWithRemoved)
        .set({
          fullName: input.fullName.trim(),
          email,
          phone,
          ...(input.diveInsurance === undefined
            ? {}
            : { diveInsurance: input.diveInsurance.trim() || null }),
          ...(dateOfBirth === undefined ? {} : { dateOfBirth }),
          // A date answers the age question, so a staffer's earlier "18 or
          // older" (H-20261007-held-seat-split-into) goes: clearing the date later must not bring back an
          // adult claim the date may have disproved (dive-domain review).
          ...(dateOfBirth ? { adultAttestedAt: null, adultAttestedByPersonId: null } : {}),
          ...(clearing
            ? { adultAttestedAt: nowDate(), adultAttestedByPersonId: input.adultAttestedByPersonId }
            : {}),
          ...(input.emergencyContactName === undefined
            ? {}
            : { emergencyContactName: input.emergencyContactName.trim() || null }),
          ...(input.emergencyContactPhone === undefined
            ? {}
            : { emergencyContactPhone: input.emergencyContactPhone.trim() || null }),
        })
        .where(and(editable, isNull(peopleWithRemoved.deletedAt)))
        .returning();
      if (!person) return { ok: false, reason: "not_found" };
      // A replaced address takes the links sent to the old one with it;
      // an added one takes nothing.
      if (contactReplaced(current, person)) {
        await revokeLinksSentToOldContact(tx, { shopId: input.shopId, personId: input.personId });
      }
      const adultAnswerUnused =
        Boolean(input.adultAttestedByPersonId) && !clearing && person.dateOfBirth !== null;
      return { ok: true, person, adultAnswerUnused };
    });
  } catch (error) {
    // Same race as the check above, closed instead of just narrowed
    // (people_shop_email_unique, CR-008): a concurrent write claimed this
    // email between the read and this write.
    if (isUniqueConstraintViolation(error)) return { ok: false, reason: "email_in_use" };
    throw error;
  }
}

/**
 * Soft-delete a diver. Bookings, cards, and rental fit stay available to
 * operations, and the record itself is untouched — this is removal from the
 * active lists, not erasure. Erasing a diver's identity and medical data is a
 * separate, one-way, owner-only operation (`anonymizeDiver`,
 * `src/features/records/anonymize/`, ADR 20260802-diver-data-erasure).
 */
export async function deleteDiver(db: AppDb, shopId: string, personId: string) {
  return db.transaction(async (tx) => {
    const now = nowDate();
    const [person] = await tx
      .update(peopleWithRemoved)
      .set({ deletedAt: now })
      .where(
        and(
          eq(peopleWithRemoved.id, personId),
          eq(peopleWithRemoved.shopId, shopId),
          isNull(peopleWithRemoved.deletedAt),
          isNull(peopleWithRemoved.mergedIntoPersonId),
        ),
      )
      .returning({ id: peopleWithRemoved.id });
    if (!person) return false;
    // A staff member who also dives can be deleted here, and a deleted person
    // cannot be the crew member a diver was promised help from.
    await releaseHelpRequestsOfPerson(tx, { shopId, personId, now });
    // A soft delete keeps the roles, so a staffer's calendar feed would keep serving the shop
    // schedule. Revoke it in this transaction, as `removeStaffMember` does; an undo does not bring
    // it back, they subscribe afresh.
    await revokePersonCapabilities(tx, {
      purposes: personPurposesThatMerge("refuse"),
      shopId,
      personId,
      now,
    });
    return true;
  });
}

/**
 * Undo a soft-delete. Refuses (returns false) if an active person at this
 * shop now holds the same email — the partial unique index would reject it
 * anyway (people_shop_email_unique, CR-008), and a diver who re-registered
 * while this one was deleted must not be silently clobbered by the undo.
 *
 * Also refuses an **erased** record. There is no undo for erasure: restoring
 * one would put a half-blank person back on the active roster with a sentinel
 * for a name and no way to recover what was destroyed. The `isNull` below is
 * the polite refusal; `people_anonymized_stays_removed` is the structural one,
 * so a future caller that forgets this clause is refused by the database
 * instead of quietly succeeding.
 */
export async function restoreDiver(db: AppDb, shopId: string, personId: string) {
  try {
    const [person] = await db
      .update(peopleWithRemoved)
      .set({ deletedAt: null })
      .where(
        and(
          eq(peopleWithRemoved.id, personId),
          eq(peopleWithRemoved.shopId, shopId),
          isNotNull(peopleWithRemoved.deletedAt),
          isNull(peopleWithRemoved.anonymizedAt),
          isNull(peopleWithRemoved.mergedIntoPersonId),
        ),
      )
      .returning({ id: peopleWithRemoved.id });
    return Boolean(person);
  } catch (error) {
    if (isUniqueConstraintViolation(error)) return false;
    throw error;
  }
}

/**
 * Whether this diver is currently removed from the active roster.
 *
 * A one-column read, for telling two `editDiver` refusals apart on the
 * failure path: "a live diver already owns that email" and "this record is
 * removed, and `editDiver` will not touch a removed row" both come back as
 * null, and reporting the second as the first told a staffer to go and fix an
 * email conflict that does not exist.
 */
export async function isDiverRemoved(db: AppDb, shopId: string, personId: string) {
  const [row] = await db
    .select({ deletedAt: peopleWithRemoved.deletedAt })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  return Boolean(row?.deletedAt);
}

const DIVER_PAGE_SIZE = PAGE_SIZE.list;

/**
 * The diver roster stays server-fed: search is `personSearchMatch`
 * (`src/db/people/person-search.ts`) over the columns the front desk actually types
 * (name, email, phone — the same predicate the command palette and the counter
 * use, so a number copied off one of them finds the row on all of them), and
 * pages are bounded so a shop with thousands of records costs one page, not the
 * whole table.
 */
/**
 * Named roster views for common front-desk jobs. Deliberately code-defined, not
 * a per-shop table: they are the three questions the counter actually asks of
 * the roster — who is on a boat today, whose paperwork needs a staffer, and who
 * still owes a safety contact. Each is a cheap WHERE clause applied to both the
 * page and its count, so filtering never breaks the paging.
 */
export type DiverFilter =
  | "all"
  | "diving_today"
  | "needs_attention"
  | "missing_contact"
  | "not_back"
  | "lapsed_regulars"
  | "removed";

const DIVER_FILTERS = [
  "all",
  "diving_today",
  "needs_attention",
  "missing_contact",
  // Dived with the shop, and not in the last twelve months: the list a shop
  // pulls to fill a quiet week.
  "not_back",
  // Three or more dive days with the shop and none in twelve months: the
  // regulars a shop may want to call. Staff decide; nothing is sent.
  "lapsed_regulars",
  // The one view that leaves the active roster behind. Removal is reversible
  // by design (`restoreDiver`), but until this existed nothing in the UI could
  // *find* a removed diver — they vanished from the list, matched no search,
  // and the record's own URL 404'd, so the undo was a few seconds long and
  // then gone forever. This is a way back to the record, not an un-removal:
  // every operational surface (booking pickers, manifests, Today) still reads
  // `isNull(deletedAt)` and is untouched by it.
  "removed",
] as const;

export function isDiverFilter(value: string | undefined): value is DiverFilter {
  return (DIVER_FILTERS as readonly string[]).includes(value ?? "");
}

/** How long without a dive puts a diver in "Not back in 12 months". */
const NOT_BACK_MONTHS = 12;

/**
 * The roster's order: by name (the default, filed under letters) or by the
 * last time the diver went out with the shop, most recent first.
 */
export type DiverSort = "name" | "last_dived";

export function isDiverSort(value: string | undefined): value is DiverSort {
  return value === "name" || value === "last_dived";
}

/**
 * **When this diver last went out with the shop**: the latest departure that
 * counts as a dive day for them (`diveDay`, the one rule every reader of dive
 * days calls) and has left, or the latest visit the importer brought across,
 * whichever is later. Null for a diver who has never been out. An imported
 * visit is a calendar day with no time, read as noon UTC so it prints as the
 * same day in every shop zone from UTC-11 to UTC+11.
 *
 * Correlated on `people.id`, so it reads one diver's rows per roster row and
 * is only ever asked of the page (or the bounded export), never the table.
 */
function lastDivedAtSql(shopId: string, now: Date) {
  return sql<Date | string | null>`greatest(
    (select max(${tripsWithDeleted.startsAt}) from ${bookings}
      inner join ${tripsWithDeleted} on ${tripsWithDeleted.id} = ${bookings.tripId} and ${tripsWithDeleted.shopId} = ${bookings.shopId}
      where ${bookings.shopId} = ${shopId} and ${bookings.personId} = ${peopleWithRemoved.id}
        and ${tripsWithDeleted.startsAt} < ${now.toISOString()}::timestamptz and ${diveDay(tripsWithDeleted)}),
    (select max((${priorVisits.visitedOn} + time '12:00')::timestamp at time zone 'UTC') from ${priorVisits}
      where ${priorVisits.shopId} = ${shopId} and ${priorVisits.personId} = ${peopleWithRemoved.id})
  )`;
}

/**
 * **How many dive days this diver has had with the shop** (glossary **Dive
 * day**), the way `diveDayOrdinal` counts them: distinct shop-local calendar
 * days across their dive-day bookings that have left and the imported visits
 * that did not fail to happen. Correlated on `people.id` like
 * `lastDivedAtSql`, so it is only asked inside the roster's own WHERE.
 */
function diveDayCountSql(shopId: string, timeZone: string, now: Date) {
  return sql<number>`(select count(*) from (
    select (${tripsWithDeleted.startsAt} at time zone ${timeZone})::date as day from ${bookings}
      inner join ${tripsWithDeleted} on ${tripsWithDeleted.id} = ${bookings.tripId} and ${tripsWithDeleted.shopId} = ${bookings.shopId}
      where ${bookings.shopId} = ${shopId} and ${bookings.personId} = ${peopleWithRemoved.id}
        and ${tripsWithDeleted.startsAt} < ${now.toISOString()}::timestamptz and ${diveDay(tripsWithDeleted)}
    union
    select ${priorVisits.visitedOn}::date as day from ${priorVisits}
      where ${priorVisits.shopId} = ${shopId} and ${priorVisits.personId} = ${peopleWithRemoved.id}
        and coalesce(${priorVisits.statusLabel}, '') !~* ${DID_NOT_HAPPEN_PATTERN}
  ) as dive_days)`;
}

/** The instant before which a last dive counts as "not back". */
export function notBackCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - NOT_BACK_MONTHS);
  return cutoff;
}

/**
 * Which side of the removal line a view looks at.
 *
 * Erased records are deliberately absent from *both*: `restoreDiver` refuses
 * them and `people_anonymized_stays_removed` refuses them again at the
 * database, so listing one under a view whose only affordance is Restore would
 * be a button that can never work (ADR 20260802-diver-data-erasure).
 */
function removalScope(filter: DiverFilter) {
  return filter === "removed"
    ? and(isNotNull(peopleWithRemoved.deletedAt), isNull(peopleWithRemoved.anonymizedAt))
    : isNull(peopleWithRemoved.deletedAt);
}

function diverFilterCondition(
  db: AppDb,
  filter: DiverFilter,
  context: { shopId: string; timeZone: string; now: Date },
) {
  const { shopId } = context;
  // "Removed" narrows by `deleted_at` alone (see `removalScope`) — there is no
  // second question to ask of a record that is off the active roster.
  if (filter === "removed") return undefined;
  if (filter === "not_back") {
    return sql`${lastDivedAtSql(shopId, context.now)} < ${notBackCutoff(context.now).toISOString()}::timestamptz`;
  }
  if (filter === "lapsed_regulars") {
    return and(
      sql`${diveDayCountSql(shopId, context.timeZone, context.now)} >= ${LAPSED_REGULAR_MIN_DAYS}`,
      sql`${lastDivedAtSql(shopId, context.now)} < ${lapsedRegularCutoff(context.now).toISOString()}::timestamptz`,
    );
  }
  if (filter === "missing_contact") {
    // "On file" needs both a name and a phone (glossary — Emergency contact), so
    // a hole in either lands the diver in this view.
    return or(
      isNull(peopleWithRemoved.emergencyContactName),
      eq(peopleWithRemoved.emergencyContactName, ""),
      isNull(peopleWithRemoved.emergencyContactPhone),
      eq(peopleWithRemoved.emergencyContactPhone, ""),
    );
  }
  if (filter === "needs_attention") {
    // The same evidence the "pending review" / "to confirm" badges on each row
    // are counted from (`summarizeDivers`), asked as a WHERE clause so the
    // count and the page agree. A diver appears once however many cards they
    // have waiting — the view answers "who", the badges answer "how many".
    //
    // Every kind of card carries the same two shapes — a card awaiting review,
    // and an imported card awaiting its one-tap confirm (ADR
    // 20260724-import-verified-cards) — so one read of `cards` names all three
    // kinds and asks both.
    return inArray(
      peopleWithRemoved.id,
      db
        .select({ personId: cards.personId })
        .from(cards)
        .where(
          and(
            inArray(cards.kind, ["level", "specialty", "nitrox"]),
            eq(cards.shopId, shopId),
            isNull(cards.deletedAt),
            or(
              eq(cards.status, "pending"),
              and(isNotNull(cards.importedAt), isNull(cards.reviewedAt)),
            ),
          ),
        ),
    );
  }
  if (filter === "diving_today") {
    // "Today" is the *shop's* calendar day, not the server's — `shopDayBounds`
    // resolves it to the exact UTC pair so this narrows a COUNT(*) correctly
    // with no second JS pass. A cancelled seat or a cancelled departure is not a dive.
    const day = shopDayBounds(context.now, context.timeZone);
    return inArray(
      peopleWithRemoved.id,
      db
        .select({ personId: bookings.personId })
        .from(bookings)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(tripsWithDeleted.shopId, shopId),
            eq(tripsWithDeleted.status, "scheduled"),
            seatNotCancelled,
            gte(tripsWithDeleted.startsAt, day.from),
            lt(tripsWithDeleted.startsAt, day.to),
          ),
        ),
    );
  }
  return undefined;
}

type RosterOptions = {
  query?: string;
  filter?: DiverFilter;
  timeZone?: string;
  now?: Date;
};

/** The roster's WHERE: shop, divers only, the removal side, the view and the search. */
function rosterScope(db: AppDb, shopId: string, options: RosterOptions) {
  const filter = options.filter ?? "all";
  const timeZone = options.timeZone ?? "UTC";
  const now = options.now ?? nowDate();
  return and(
    eq(peopleWithRemoved.shopId, shopId),
    eq(personRoles.role, "diver"),
    removalScope(filter),
    diverFilterCondition(db, filter, { shopId, timeZone, now }),
    personSearchMatch(peopleWithRemoved, { shopId, query: options.query?.trim() ?? "" }),
  );
}

/** Name then id, or most recent dive first with the never-dived last; both total orders. */
function rosterOrder(sort: DiverSort | undefined, lastDivedAt: ReturnType<typeof lastDivedAtSql>) {
  return sort === "last_dived"
    ? [
        sql`${lastDivedAt} desc nulls last`,
        asc(peopleWithRemoved.fullName),
        asc(peopleWithRemoved.id),
      ]
    : [asc(peopleWithRemoved.fullName), asc(peopleWithRemoved.id)];
}

export async function listDiverSummaries(
  db: AppDb,
  shopId: string,
  options: {
    query?: string;
    page?: number;
    limit?: number;
    filter?: DiverFilter;
    /** The shop's own timezone — what "diving today" is measured against. */
    timeZone?: string;
    now?: Date;
    sort?: DiverSort;
  } = {},
) {
  const now = options.now ?? nowDate();
  const scope = rosterScope(db, shopId, { ...options, now });
  const lastDivedAt = lastDivedAtSql(shopId, now);

  // Offset rather than keyset. The roster used to page forward-only by cursor,
  // which meant a staffer three pages into "who is missing a safety contact"
  // could only start over — there was no way back one page, and no way to say
  // where they were. Name-then-id is a total order, so an offset lands exactly
  // where "Page 3 of 7" claims (ADR 20260803-one-pagination-model).
  const page = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? DIVER_PAGE_SIZE,
    countRows: async () => {
      const [counted] = await db
        .select({ total: count() })
        .from(includingRemoved(peopleWithRemoved))
        .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
        .where(scope);
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({ person: peopleWithRemoved, lastDivedAt })
        .from(includingRemoved(peopleWithRemoved))
        .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
        .where(scope)
        .orderBy(...rosterOrder(options.sort, lastDivedAt))
        .limit(limit)
        .offset(offset),
  });

  // The roster list renders in the browser, so the whole row would ship
  // there. Drop at the boundary rather than relying on the UI not to show it:
  // every diver's date of birth (some of them minors'), their dive-insurance
  // policy identifier, and their emergency contact (a third party's name and
  // number, never the diver's own) are things the roster does not render and
  // has no business handing out. The importer now fills those columns
  // roster-wide in one click, so what used to be incidental is systemic
  // (`security-reviewer` finding).
  return {
    divers: page.rows.map(({ person, lastDivedAt: last }) => ({
      ...person,
      lastDivedAt: last === null ? null : new Date(last),
      dateOfBirth: null,
      diveInsurance: null,
      emergencyContactName: null,
      emergencyContactPhone: null,
    })),
    total: page.total,
    page: page.page,
    pageCount: page.pageCount,
    pageSize: page.pageSize,
  };
}

/**
 * Returning divers a staffer can drop straight onto a trip without re-entering
 * them — the "enter once, reuse everywhere" path that keeps the roster from
 * minting a second person row (and orphaning the first diver's certs, waivers,
 * and rental fit) every time a regular books. Same `personSearchMatch` over
 * name/email/phone the diver roster and command palette use, bounded to a
 * handful of matches. Excludes soft-deleted records and anyone already holding
 * an active seat on this trip — the roster can't book them twice. Carries each
 * candidate's rental fit so the picker can show "fit on file — carries over".
 */
export async function listBookableDivers(
  db: AppDb,
  shopId: string,
  tripId: string,
  options: { query?: string; limit?: number } = {},
): Promise<BookableDiver[]> {
  const query = options.query?.trim() ?? "";
  if (!query) return [];
  const limit = options.limit ?? 6;

  const bookedRows = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), seatNotCancelled));
  const bookedIds = bookedRows.map((row) => row.personId);

  const rows = await db
    .select({ person: getViewSelectedFields(people) })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        eq(personRoles.role, "diver"),
        personSearchMatch(people, { shopId, query }),
        bookedIds.length ? notInArray(people.id, bookedIds) : undefined,
      ),
    )
    .orderBy(asc(people.fullName), asc(people.id))
    .limit(limit);

  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.person.id);
  const profiles = await db
    .select()
    .from(rentalFitProfiles)
    .where(and(eq(rentalFitProfiles.shopId, shopId), inArray(rentalFitProfiles.personId, ids)));
  const fitByPerson = new Map(profiles.map((profile) => [profile.personId, profile]));
  return rows.map((row) => ({
    person: row.person,
    rentalFit: fitByPerson.get(row.person.id) ?? null,
  }));
}

/** Whether `personId` already holds a seat on the departure (a cancelled seat is not one). */
export async function isSeatedOnTrip(
  db: AppDb,
  shopId: string,
  tripId: string,
  personId: string,
): Promise<boolean> {
  const [booked] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        eq(bookings.personId, personId),
        seatNotCancelled,
      ),
    )
    .limit(1);
  return Boolean(booked);
}

/**
 * The same returning-diver shape for a request that already points at a person.
 * Looking up by id keeps "book this person" exact even when two divers share a
 * name, while the trip and active-booking checks keep a stale request from
 * creating a duplicate seat.
 */
export async function getBookableDiver(
  db: AppDb,
  shopId: string,
  tripId: string,
  personId: string,
): Promise<BookableDiver | null> {
  if (await isSeatedOnTrip(db, shopId, tripId, personId)) return null;

  const [row] = await db
    .select({ person: getViewSelectedFields(people) })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(and(eq(people.id, personId), eq(people.shopId, shopId), eq(personRoles.role, "diver")))
    .limit(1);
  if (!row) return null;

  const [rentalFit] = await db
    .select()
    .from(rentalFitProfiles)
    .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)))
    .limit(1);
  return { person: row.person, rentalFit: rentalFit ?? null };
}

const clearedBy = alias(includingRemoved(peopleWithRemoved), "no_certification_cleared_by");
const attestedBy = alias(includingRemoved(peopleWithRemoved), "adult_attested_by");
const drysuitSeenBy = alias(includingRemoved(peopleWithRemoved), "drysuit_experience_seen_by");
const levelReviewer = alias(includingRemoved(peopleWithRemoved), "level_certification_reviewer");
const levelChecker = alias(
  includingRemoved(peopleWithRemoved),
  "level_certification_agency_checker",
);
const juniorReviewer = alias(includingRemoved(peopleWithRemoved), "junior_card_reviewer");
const specialtyReviewer = alias(
  includingRemoved(peopleWithRemoved),
  "specialty_certification_reviewer",
);
const nitroxReviewer = alias(includingRemoved(peopleWithRemoved), "nitrox_certification_reviewer");

/**
 * One diver's whole record.
 *
 * `includeRemoved` is what makes removal reversible from the UI. A removed
 * diver's record used to 404, so the only way back was the few seconds the
 * undo toast was on screen — after that a shop owner had a person on file they
 * could neither see nor restore. Callers that drive shop work leave it off and
 * keep the old behaviour; the diver record turns it on so the page can render
 * the record with a Restore on it. `person.deletedAt` tells a caller which one
 * it got, and every surface that acts on a diver is expected to read it.
 *
 * An **erased** record is still absent either way — `anonymizeDiver` soft-deletes
 * as part of erasing, and there is no undo for that (ADR 20260802-diver-data-erasure).
 */
export async function getDiverProfile(
  db: AppDb,
  shopId: string,
  personId: string,
  options: { includeRemoved?: boolean } = {},
) {
  const [personRow] = await db
    .select({
      person: peopleWithRemoved,
      clearedByName: clearedBy.fullName,
      adultAttestedByName: attestedBy.fullName,
      drysuitExperienceSeenByName: drysuitSeenBy.fullName,
      // Any release of the person failed its seal, on the read
      // that is already here: the release's door says so with no seat ahead.
      waiverSealFailed: personSealFailed(peopleWithRemoved.shopId, peopleWithRemoved.id),
    })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .leftJoin(
      clearedBy,
      and(
        eq(clearedBy.id, peopleWithRemoved.noCertificationClearedByPersonId),
        eq(clearedBy.shopId, shopId),
      ),
    )
    .leftJoin(
      drysuitSeenBy,
      and(
        eq(drysuitSeenBy.id, peopleWithRemoved.drysuitExperienceSeenByPersonId),
        eq(drysuitSeenBy.shopId, shopId),
        isNull(drysuitSeenBy.anonymizedAt),
      ),
    )
    .leftJoin(
      attestedBy,
      and(
        eq(attestedBy.id, peopleWithRemoved.adultAttestedByPersonId),
        eq(attestedBy.shopId, shopId),
        // An erased staffer is "staff", never the erasure placeholder.
        isNull(attestedBy.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(peopleWithRemoved.id, personId),
        eq(peopleWithRemoved.shopId, shopId),
        eq(personRoles.role, "diver"),
        options.includeRemoved
          ? isNull(peopleWithRemoved.anonymizedAt)
          : isNull(peopleWithRemoved.deletedAt),
      ),
    )
    .limit(1);
  if (!personRow) return null;

  const [
    levelCards,
    specialtyCards,
    nitroxCards,
    profile,
    bookingRows,
    personOrders,
    personBookingPayments,
    visitRows,
    signedWaivers,
    waiverTemplate,
    waiverRequest,
    waiverChannels,
    shopRows,
    staffRoleRows,
    friendsBrought,
  ] = await Promise.all([
    db
      .select({
        card: cards,
        reviewedByName: levelReviewer.fullName,
        juniorStatusVerifiedByName: juniorReviewer.fullName,
        agencyCheckVerdictByName: levelChecker.fullName,
      })
      .from(cards)
      .leftJoin(
        levelChecker,
        and(
          eq(levelChecker.id, cards.agencyCheckVerdictByPersonId),
          eq(levelChecker.shopId, shopId),
          isNull(levelChecker.anonymizedAt),
        ),
      )
      .leftJoin(
        levelReviewer,
        and(
          eq(levelReviewer.id, cards.reviewedByPersonId),
          eq(levelReviewer.shopId, shopId),
          // An erased staffer is "staff", never the erasure placeholder.
          isNull(levelReviewer.anonymizedAt),
        ),
      )
      .leftJoin(
        juniorReviewer,
        and(
          eq(juniorReviewer.id, cards.juniorStatusVerifiedByPersonId),
          eq(juniorReviewer.shopId, shopId),
          isNull(juniorReviewer.anonymizedAt),
        ),
      )
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.shopId, shopId),
          eq(cards.personId, personId),
          isNull(cards.deletedAt),
        ),
      )
      .orderBy(
        desc(cards.createdAt),
        asc(cards.agency),
        asc(cards.level),
        asc(cards.identifier),
        asc(cards.id),
      ),
    db
      .select({ card: cards, reviewedByName: specialtyReviewer.fullName })
      .from(cards)
      .leftJoin(
        specialtyReviewer,
        and(
          eq(specialtyReviewer.id, cards.reviewedByPersonId),
          eq(specialtyReviewer.shopId, shopId),
          // An erased staffer is "staff", never the erasure placeholder.
          isNull(specialtyReviewer.anonymizedAt),
        ),
      )
      .where(
        and(
          eq(cards.kind, "specialty"),
          eq(cards.shopId, shopId),
          eq(cards.personId, personId),
          isNull(cards.deletedAt),
        ),
      )
      .orderBy(
        desc(cards.createdAt),
        asc(cards.agency),
        asc(cards.specialty),
        asc(cards.identifier),
        asc(cards.id),
      ),
    db
      .select({ card: cards, reviewedByName: nitroxReviewer.fullName })
      .from(cards)
      .leftJoin(
        nitroxReviewer,
        and(
          eq(nitroxReviewer.id, cards.reviewedByPersonId),
          eq(nitroxReviewer.shopId, shopId),
          // An erased staffer is "staff", never the erasure placeholder.
          isNull(nitroxReviewer.anonymizedAt),
        ),
      )
      .where(
        and(
          eq(cards.kind, "nitrox"),
          eq(cards.shopId, shopId),
          eq(cards.personId, personId),
          isNull(cards.deletedAt),
        ),
      )
      .orderBy(desc(cards.createdAt), asc(cards.agency), asc(cards.identifier), asc(cards.id)),
    db
      .select()
      .from(rentalFitProfiles)
      .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)))
      .limit(1),
    db
      // The diver's own stars for each seat, if they left any: one of the
      // things the story says was notable about a trip. One review per
      // booking, so the join never multiplies a row.
      .select({
        booking: bookings,
        trip: tripsWithDeleted,
        course: courses,
        reviewRating: tripReviews.rating,
        // The one dive-day rule, asked of this seat: the standing
        // line counts what the milestone and the recap count.
        numberedDiveDay: sql<boolean>`${numberedDiveDay(tripsWithDeleted)}`,
        // Out with the shop that day in any seat, a ride-along or a snorkel
        // included, on a seat known to be theirs: the standing line's "last
        // out", which a rider regular keeps.
        outWithShop: sql<boolean>`(${diveDay(tripsWithDeleted)}) and ${bookings.identityUnconfirmedAt} is null`,
      })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
      .leftJoin(
        tripReviews,
        and(eq(tripReviews.bookingId, bookings.id), eq(tripReviews.shopId, shopId)),
      )
      .where(and(eq(bookings.shopId, shopId), eq(bookings.personId, personId)))
      .orderBy(
        desc(tripsWithDeleted.startsAt),
        asc(tripsWithDeleted.title),
        asc(tripsWithDeleted.id),
      ),
    listOrdersForPerson(db, shopId, personId),
    listPersonBookingPayments(db, shopId, personId),
    // History from the shop's prior system (ADR 20260725-import-prior-visits).
    // Read here and rendered on the profile only — deliberately not joined into
    // anything readiness, capacity, prep, or reporting consumes.
    db
      .select()
      .from(priorVisits)
      .where(and(eq(priorVisits.shopId, shopId), eq(priorVisits.personId, personId)))
      .orderBy(desc(priorVisits.visitedOn)),
    // The diver's signed releases *at this shop*. A waiver is signed once and
    // carries across every booking they have here, so "have they signed?" is a
    // fact about the person and the shop — read here, alongside their cards and
    // sizes, rather than reconstructed per booking by whoever needs it.
    listSignedWaiversByPerson(db, shopId, [personId]),
    getCurrentWaiverGeneration(db, shopId),
    getDiverWaiverRequestStatus(db, shopId, personId),
    getDiverWaiverChannelStates(db, shopId, personId),
    // The shop's zone, for the guardian rule: a minor's solo signature reads as
    // its own standing here rather than as "Signed" (src/lib/people/guardian.ts).
    db.select({ timezone: shops.timezone }).from(shops).where(eq(shops.id, shopId)).limit(1),
    // Whether this diver also works here: deleting them then takes them off
    // the team and away from sign-in, and the Delete control says so.
    db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(and(eq(personRoles.personId, personId), inArray(personRoles.role, [...STAFF_ROLES])))
      .limit(1),
    // Who they brought: the record's one line names it.
    friendsBroughtBy(db, shopId, personId),
  ]);
  const shopTimezone = shopRows[0]?.timezone ?? "UTC";
  const waiverNow = nowDate();
  // **The crew's standing word on each of this diver's seats** (dive-domain
  // review of the demo layer). The story decided "sailed" off the booking and
  // the trip alone, so a seat the crew marked `not_boarded` at the dock read
  // as a dive, and could be the diver's first. Read through the manifest's own
  // readers, which already apply the supersession every reader of the trail
  // applies; the rule over them is `seatSailed` (src/features/bookings/seat-sailed.ts).
  const diverTripIds = [...new Set(bookingRows.map((row) => row.trip.id))];
  const [dockResults, afterDiveResults] = await Promise.all([
    listDepartureRollCallByTrip(db, shopId, diverTripIds),
    listAfterDiveRollCallByTrip(db, shopId, diverTripIds),
  ]);

  // **A booker's "Under 18" on a seat still ahead speaks for the record**
  // (Option A): the roster for that seat already asks for the
  // guardian, so the record must not say "Signed" over the same release. A
  // date of birth on file still decides; none is ever written from the stamp.
  const minorDeclared = minorDeclaredOnLiveUpcomingSeat(
    bookingRows.map((row) => ({ ...row.booking, trip: row.trip })),
    waiverNow,
  );
  const waiver = shopWaiverStanding({
    personSignedWaivers: signedWaivers.get(personId) ?? [],
    currentTemplateVersion: waiverTemplate?.materialGeneration ?? null,
    signer: {
      dateOfBirth: personRow.person.dateOfBirth,
      minorDeclared,
      timezone: shopTimezone,
    },
    // The furthest instant any upcoming seat's roster measures this release
    // at, so the record says "runs out before the trip" for the
    // same diver the roster blocks for it, not "Signed".
    through: bookingRows.reduce<Date | undefined>((latest, row) => {
      if (row.booking.status === "cancelled" || row.trip.deletedAt) return latest;
      if (row.trip.status !== "scheduled") return latest;
      const at = waiverClockInstant({
        now: waiverNow,
        startsAt: row.trip.startsAt,
        endsAt: row.trip.endsAt,
      });
      return !latest || at > latest ? at : latest;
    }, undefined),
    now: waiverNow,
  });
  const medicalEarlierReferral =
    waiver.state === "medical_review"
      ? await earlierReferralForOpenHold(db, shopId, personId, shopTimezone)
      : null;
  const diverMedicalForm =
    waiver.state === "medical_review"
      ? await getDiverMedicalFormForHold(db, shopId, personId)
      : null;

  return {
    person: personRow.person,
    noCertificationClearedByName: personRow.clearedByName,
    /** Who said, at a split, that this diver is 18 or older (H-20261007-held-seat-split-into). */
    adultAttestedByName: personRow.adultAttestedByName,
    /** Who recorded seeing this diver dive dry; staff-observed, never a card. */
    drysuitExperienceSeenByName: personRow.drysuitExperienceSeenByName,
    /** This diver also holds a staff role at this shop. */
    holdsStaffRole: staffRoleRows.length > 0,
    /** Distinct people who booked on a link from one of this diver's recaps. */
    friendsBrought,
    certifications: levelCards.map(
      ({ card, reviewedByName, juniorStatusVerifiedByName, agencyCheckVerdictByName }) => ({
        ...asLevelCard(card),
        reviewedByName,
        juniorStatusVerifiedByName,
        agencyCheckVerdictByName,
      }),
    ),
    specialtyCertifications: specialtyCards.map(({ card, reviewedByName }) => ({
      ...asSpecialtyCard(card),
      reviewedByName,
    })),
    nitroxCertifications: nitroxCards.map(({ card, reviewedByName }) => ({
      ...asNitroxCard(card),
      reviewedByName,
    })),
    rentalFit: profile[0] ?? null,
    bookings: bookingRows.map((row) => ({
      ...row,
      rollCall: {
        dock: dockResults.get(row.trip.id)?.get(row.booking.id) ?? null,
        afterDive: afterDiveResults.get(row.trip.id)?.get(row.booking.id) ?? null,
      },
    })),
    orders: personOrders,
    bookingPayments: personBookingPayments,
    priorVisits: visitRows,
    /**
     * Where the diver stands with the shop's release — a code and dates, never
     * the signed medical answers, which stay on the waiver surfaces built to
     * review them.
     */
    waiver,
    /**
     * A live seat still ahead was booked as "Under 18". With no
     * date of birth on file, the record reads the release as a minor's and
     * asks the staffer for the date.
     */
    minorDeclared,
    /**
     * The earlier referral a physician's letter dated before the open one could
     * cover, for the recording form; null when nothing is held or
     * there is none.
     */
    medicalEarlierReferral,
    /**
     * The newest signed doctor's form the diver sent from the doctor's page
     * for a hold nobody has answered: which release holds it and
     * when it arrived, never the file. Null when nothing is held or none was sent.
     */
    diverMedicalForm,
    waiverRequest,
    /**
     * Some release of this diver's failed its seal check and no clean
     * signature since replaced it (`personSealFailed`): the release's door
     * reads "Changed after signing" whether or not a seat is ahead.
     */
    waiverSealFailed: personRow.waiverSealFailed,
    /**
     * What we know about each way of handing this diver's outstanding link
     * over, so the delivery buttons can wear their own last outcome instead of
     * all three claiming the same one.
     */
    waiverChannels,
  };
}

/**
 * Finds divers in a shop whose names match exactly (case-insensitive) or are similar
 * (similarity score > 0.4 using pg_trgm similarity), each with the last dive day
 * this shop can put behind the name.
 *
 * **Two queries, never one per candidate.** The dive days are one grouped read
 * over the five ids the name search just returned; a per-row lookup here would
 * put five round trips in front of a staffer with a queue at the desk.
 */
export async function findSimilarDivers(
  db: AppDb,
  shopId: string,
  fullName: string,
): Promise<SimilarDiver[]> {
  const trimmed = fullName.trim();
  const lowerName = trimmed.toLowerCase();

  const candidates = await db
    .select({
      id: people.id,
      fullName: people.fullName,
      email: people.email,
      phone: people.phone,
      dateOfBirth: people.dateOfBirth,
    })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        eq(personRoles.role, "diver"),
        or(
          eq(sql`lower(${people.fullName})`, lowerName),
          sql`similarity(lower(${people.fullName}), ${lowerName}) > 0.4`,
        ),
      ),
    )
    .orderBy(desc(sql`similarity(lower(${people.fullName}), ${lowerName})`))
    .limit(5);
  if (candidates.length === 0) return [];

  const lastDiveDay = await lastDiveDaysHere(
    db,
    shopId,
    candidates.map((candidate) => candidate.id),
  );
  return candidates.map((candidate) => ({
    ...candidate,
    lastDiveDayAt: lastDiveDay.get(candidate.id) ?? null,
  }));
}

/**
 * The last dive day this shop can put behind each person, in one grouped read:
 * the evidence line on the counter's name-match prompt (`SimilarDiver`) and on
 * a held seat's "Same person" confirm, so the two can never
 * disagree about one person at one desk.
 *
 * A person this shop has no dive day for is absent from the map.
 *
 * `exceptTripId` leaves one departure out: a held seat asks about the person it
 * was matched to, and the departure it sits on is the claim being checked, not
 * evidence for it.
 */
export async function lastDiveDaysHere(
  db: AppDb,
  shopId: string,
  personIds: readonly string[],
  options: { exceptTripId?: string; now?: Date } = {},
): Promise<Map<string, Date>> {
  if (personIds.length === 0) return new Map();
  const now = options.now ?? nowDate();
  const dived = await db
    .select({ personId: bookings.personId, lastDiveDayAt: max(tripsWithDeleted.startsAt) })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        // Both tables scoped, not only the one this read starts from: this
        // answer must not be reachable from another shop's row by any path.
        eq(bookings.shopId, shopId),
        eq(tripsWithDeleted.shopId, shopId),
        inArray(bookings.personId, [...personIds]),
        // The one dive-day rule (`src/db/trips/dive-days.ts`), shared with the
        // recap's count and the fly-safe advisory.
        diveDay(tripsWithDeleted),
        lt(tripsWithDeleted.startsAt, now),
        options.exceptTripId ? ne(tripsWithDeleted.id, options.exceptTripId) : undefined,
      ),
    )
    .groupBy(bookings.personId);

  const lastDiveDay = new Map<string, Date>();
  for (const row of dived) {
    if (row.lastDiveDayAt) lastDiveDay.set(row.personId, row.lastDiveDayAt);
  }
  return lastDiveDay;
}
