import type { BookableDiver, SimilarDiver } from "@/lib/people/diver-choice-types";

export type { BookableDiver, SimilarDiver } from "@/lib/people/diver-choice-types";

import {
  and,
  asc,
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
import { revokePersonCapabilities } from "@/db/accounts/capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { contactReplaced, revokeLinksSentToOldContact } from "@/db/people/contact-change";
import { createPerson } from "@/db/people/people";
import { storedPhone } from "@/db/people/person-phone";
import { personSearchMatch } from "@/db/people/person-search";
import { recordDiverActivity } from "@/db/platform/operations";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  bookings,
  courses,
  includingRemoved,
  type Person,
  people,
  peopleWithRemoved,
  personRoles,
  rentalFitProfiles,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { diveDay } from "@/db/trips/dive-days";
import { seatNotCancelled } from "@/db/trips/trips";
import { releaseHelpRequestsOfPerson } from "@/features/messages/help-requests";
import { personPurposesThatMerge } from "@/lib/accounts/capabilities";
import { nowDate } from "@/lib/time/clock";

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
    if (violatesUniqueIndex(error, "people_shop_email_unique")) return null;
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
    if (violatesUniqueIndex(error, "people_shop_email_unique"))
      return { ok: false, reason: "email_in_use" };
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
    if (violatesUniqueIndex(error, "people_shop_email_unique")) return false;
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
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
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
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
): Promise<BookableDiver | null> {
  if (await isSeatedOnTrip(db, { shopId, tripId, personId })) return null;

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

/**
 * Finds divers in a shop whose names match exactly (case-insensitive) or are similar
 * (similarity score > 0.4 using pg_trgm similarity), closest first, each with the last dive day
 * this shop can put behind the name.
 */
export async function findSimilarDivers(
  db: AppDb,
  shopId: string,
  fullName: string,
): Promise<SimilarDiver[]> {
  const [matches] = await findSimilarDiversFor(db, shopId, [fullName]);
  return matches ?? [];
}

/** `findSimilarDivers` for a list of names, answered in the order asked: two queries, however many names. */
export async function findSimilarDiversFor(
  db: AppDb,
  shopId: string,
  fullNames: readonly string[],
): Promise<SimilarDiver[][]> {
  if (fullNames.length === 0) return [];
  const lowerNames = fullNames.map((name) => name.trim().toLowerCase());
  const typed = db
    .select({ name: sql`typed_name.name`.mapWith(people.fullName).as("name") })
    .from(sql`unnest(${sql.param([...new Set(lowerNames)])}::text[]) as typed_name(name)`)
    .as("typed");
  const closeness = sql`similarity(lower(${people.fullName}), ${typed.name})`;
  const closest = db
    .select({
      id: people.id,
      fullName: people.fullName,
      email: people.email,
      phone: people.phone,
      dateOfBirth: people.dateOfBirth,
      closeness: closeness.as("closeness"),
    })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        eq(personRoles.role, "diver"),
        or(eq(sql`lower(${people.fullName})`, typed.name), sql`${closeness} > 0.4`),
      ),
    )
    .orderBy(desc(closeness), asc(people.fullName), asc(people.id))
    .limit(5)
    .as("closest");
  const found = await db
    .select({
      name: typed.name,
      diver: {
        id: closest.id,
        fullName: closest.fullName,
        email: closest.email,
        phone: closest.phone,
        dateOfBirth: closest.dateOfBirth,
      },
    })
    .from(typed)
    .crossJoinLateral(closest)
    .orderBy(desc(closest.closeness), asc(closest.fullName), asc(closest.id));

  const lastDiveDay = await lastDiveDaysHere(db, shopId, [
    ...new Set(found.map(({ diver }) => diver.id)),
  ]);
  const byName = Map.groupBy(found, (row) => row.name);
  return lowerNames.map((name) =>
    (byName.get(name) ?? []).map(({ diver }) => ({
      ...diver,
      lastDiveDayAt: lastDiveDay.get(diver.id) ?? null,
    })),
  );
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
