import { and, asc, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { crewMarks, markCrewPersonId } from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { clearCrewAwayAcknowledgements } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { flushUrgentCrewNotices, recordCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { listCrewAvailabilityBlocks } from "@/db/crew-and-boats/crew-requests";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import {
  crewHaveScheduledShifts,
  crewWithScheduledShifts,
} from "@/db/crew-and-boats/crew-shift-scheduling";
import {
  people,
  personRoles,
  rollCallEvents,
  tripAssignments,
  tripHelpRequests,
  tripScheduleDays,
  trips,
} from "@/db/schema";
import { invalidateTrainingPlansForCrewChange } from "@/db/training/training-plan-crew";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { reviewManifestChange } from "@/lib/boarding/manifest-change-review";
import { blockCoversMeetings } from "@/lib/crew-and-boats/crew-requests";
import { countInWaterCrew, type TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { shopDayOf } from "@/lib/day/shop-day";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import { hasReturned, hasSailed } from "@/lib/trips/trips";
import {
  type DepartureWindow,
  legWindow,
  proposedDepartureWindows,
  windowsOverlap,
} from "./trips-clashes";
import { livePerson, liveTrip } from "./trips-live";

/**
 * Who is working a departure.
 *
 * Two write doors with the same guards: `setTripCrew` replaces the whole crew,
 * `changeTripCrew` applies one assignment change without disturbing concurrent
 * edits. Both prove the trip belongs to the shop inside the transaction —
 * `trip_assignments` carries no `shop_id` of its own (CR-007) — both refuse to
 * drop anybody carrying per-person roll-call history (ADR
 * 20260803-per-person-crew-roll-call), both require a course session to keep an
 * instructor, and both read who is doing what through `countInWaterCrew`
 * (`src/lib/crew-and-boats/crew-roles.ts`) rather than re-deriving it from `person_roles`.
 *
 * Neither refuses an over-ratio crew: the manifest is a safety document and
 * must say who is actually aboard. The gap surfaces as `over_ratio`, and new
 * bookings are still refused at the tightened cap in `createBookingRecord`.
 */

/**
 * The columns of a staff member every `listStaff` caller reads, and no more
 * (app audit 2026-10-07, item 28). A person row also carries contact details,
 * a date of birth, an emergency contact and insurance; none of the callers
 * (Today's queue, the trip overview, staffing, the crew pickers) renders
 * them, and the compiler is what proves it - a caller reaching for a dropped
 * column does not type-check.
 */
const staffPersonColumns = {
  id: people.id,
  fullName: people.fullName,
  staffPhotoPath: people.staffPhotoPath,
  spokenLanguages: people.spokenLanguages,
  crewPublicConsentAt: people.crewPublicConsentAt,
  crewPublicName: people.crewPublicName,
};

/** One staff member as {@link listStaff} returns them. */
export type StaffPerson = {
  [K in Exclude<
    keyof typeof staffPersonColumns,
    "staffPhotoPath"
  >]: (typeof people.$inferSelect)[K];
} & { staffPhotoPath?: string | null };

/** All people holding at least one staff role in the shop, with their roles. */
export async function listStaff(
  db: AppDb,
  shopId: string,
): Promise<{ person: StaffPerson; roles: string[] }[]> {
  const rows = await db
    .select({ person: staffPersonColumns, role: personRoles.role })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(eq(people.shopId, shopId), livePerson(), inArray(personRoles.role, [...STAFF_ROLES])),
    )
    // Name, then id so two namesakes keep their places between loads, then the
    // role enum's own order (most senior first) so each person's roles do too
    // (issue #2176).
    .orderBy(asc(people.fullName), asc(people.id), asc(personRoles.role));
  const byId = new Map<string, { person: StaffPerson; roles: string[] }>();
  for (const { person, role } of rows) {
    const entry = byId.get(person.id) ?? { person, roles: [] };
    entry.roles.push(role);
    byId.set(person.id, entry);
  }
  return [...byId.values()];
}

/**
 * `trip_assignments` has no `shop_id` of its own (CR-007) — every read here
 * proves membership by joining through the trip that owns it, the same
 * pattern `setTripCrew` uses for its write, rather than trusting a bare
 * trip UUID the caller might supply for any shop.
 */
export async function getTripCrewIds(db: AppDb, shopId: string, tripId: string): Promise<string[]> {
  const rows = await db
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .where(and(eq(tripAssignments.tripId, tripId), eq(trips.shopId, shopId), liveTrip()));
  return rows.map((r) => r.personId);
}

/** One crew member the move would put somewhere they cannot be. */
export type CrewMoveConflict = {
  personId: string;
  fullName: string;
  /** The other departure they are on, for a clash; absent for a blackout. */
  otherTitle?: string;
  /**
   * Which other departure, for a clash; absent for a blackout. The clash list
   * dedupes on the person-and-departure pair (issue #1777), as
   * {@link CrewClash} does.
   */
  otherTripId?: string;
};

export type CrewMoveConflicts = {
  /**
   * Already crewing another departure whose window **overlaps** the one this
   * move proposes. A physical impossibility, not a busy day.
   */
  clashes: CrewMoveConflict[];
  /** Told the shop, in their own words, that they are away on one of those days. */
  away: CrewMoveConflict[];
};

/**
 * Who among these crew members is on another live, scheduled departure whose
 * window meets any of `windows`: the move preview's read (`crewMoveConflicts`,
 * shifted windows). The standing batch (`crewClashesByTrip`) builds its own
 * self-join; both ask the same half-open per-leg predicate (`windowsOverlap`
 * over `legWindow`, src/db/trips/trips-clashes.ts), so they cannot disagree about a
 * pair of boats. Rows fan out per leg of the *other* departure, so callers
 * dedupe.
 *
 * ## The window, not the day
 *
 * A clash is a **time overlap**, never "the same calendar day". `setTripCrew`
 * and `changeTripCrew` refuse exactly this overlap, so a looser reading would
 * flag states the model deliberately allows; and a morning two-tank plus an
 * afternoon single is an ordinary double shift. A warning that is routinely
 * wrong is one crews click past (#757, #1203).
 *
 * Tenancy is proved through `trips` on both sides, because `trip_assignments`
 * carries no `shop_id` of its own (CR-007). Reads only.
 */
async function overlappingCrewDepartures(
  db: AppDb,
  shopId: string,
  tripId: string,
  crewIds: readonly string[],
  windows: readonly DepartureWindow[],
) {
  return db
    .select({
      personId: tripAssignments.personId,
      fullName: people.fullName,
      otherTripId: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(people, eq(people.id, tripAssignments.personId))
    .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, trips.id))
    .where(
      and(
        liveTrip(),
        eq(trips.shopId, shopId),
        // A called-off departure holds nobody's day; `crewBusyElsewhere`,
        // `setTripCrew`'s own conflict check, reads it the same way.
        eq(trips.status, "scheduled"),
        ne(trips.id, tripId),
        inArray(tripAssignments.personId, [...crewIds]),
        eq(people.shopId, shopId),
        isNull(people.deletedAt),
        // The predicate `setTripCrew` refuses on, against the *other* side's
        // own legs where it has them.
        or(...windows.map((day) => windowsOverlap(legWindow(tripScheduleDays, trips), day))),
      ),
    )
    .orderBy(asc(people.fullName), asc(trips.startsAt));
}

/**
 * One crew member this departure cannot sail with as it stands: they are on
 * another departure whose hours overlap it.
 */
export type CrewClash = {
  personId: string;
  fullName: string;
  otherTripId: string;
  /** The other departure they are on, named — never "another departure". */
  otherTitle: string;
};

/**
 * **The clash a departure is standing in right now** (issue #1695): no
 * proposed move, no panel open.
 *
 * `setTripCrew` and `changeTripCrew` refuse to *write* this state, so a shop
 * reaches it through a write that moves the *boat* without reading the roster:
 *
 * 1. **`moveTrip`**: the window shifts, the crew stay, two hulls count on one
 *    divemaster. Its Move panel warns first.
 * 2. **`updateTripRecord`** (src/db/trips/trips-record.ts): About -> Details writes
 *    `starts_at`/`ends_at` and replaces `trip_schedule_days` with no crew read.
 * 3. **`reinstateTrip`**: reinstating a called-off departure
 *    whose crew were rostered elsewhere meanwhile (`trips-crew.test.ts`).
 *
 * Doors 2 and 3 redirect with a `?notice=` that re-opens About, so this read
 * speaks on the next paint.
 *
 * **A read, never a row**: computed from the roster each time, so nothing goes
 * stale or needs clearing (`.claude/rules/db.md`). **Information, not a gate**:
 * a move neither refuses a clash nor drops the crew (issue #1345); the owner
 * assigns crew.
 *
 * The subject must be `scheduled` too, and **not home yet**: a departure a
 * buffered hour past its return (`hasReturned`) reports nothing, because a
 * permanent, unfixable clash on last month's charter is the warning a shop
 * learns to scroll past. `now` is read through the clock so the frozen e2e
 * clock reaches it.
 */
export async function crewClashes(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
): Promise<CrewClash[]> {
  const clashes = (await crewClashesByTrip(db, shopId, [tripId], now)).get(tripId) ?? [];
  return clashes.map(({ legs: _legs, ...clash }) => clash);
}

/**
 * A {@link CrewClash} with **which of the subject's own legs** it falls on —
 * the windows of this departure that overlap the other one. A multi-day course
 * clashing on its third morning is a clash still to fix on the first two and a
 * boat out with it on the third, so a reader that splits "before it sails" from
 * "once it has" (Today, H-20260916-may-one-hull-carry) needs the leg rather than the departure.
 */
export type CrewClashOnLegs = CrewClash & { legs: DepartureWindow[] };

/**
 * {@link crewClashes} for many departures in **one query** (H-20260916-may-one-hull-carry, issue #1776):
 * Today asks it of every boat in its window, and the departure page is this
 * with one id.
 *
 * A self-join on `trip_assignments`: each subject departure's crew matched to
 * the same person on another live, scheduled departure whose leg overlaps one
 * of the subject's own legs. The subject must be this shop's, live and
 * scheduled; one already **home** is dropped by `hasReturned` per departure.
 *
 * A subject id gets an entry only when it has a clash. Each clash carries the
 * subject's legs it falls on ({@link CrewClashOnLegs}), earliest first.
 */
export async function crewClashesByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
  now: Date = nowDate(),
): Promise<Map<string, CrewClashOnLegs[]>> {
  const byTrip = new Map<string, CrewClashOnLegs[]>();
  if (tripIds.length === 0) return byTrip;

  const subject = alias(trips, "subject_trip");
  const subjectCrew = alias(tripAssignments, "subject_crew");
  const subjectDay = alias(tripScheduleDays, "subject_day");
  const rows = await db
    .select({
      tripId: subject.id,
      subjectStartsAt: subject.startsAt,
      subjectEndsAt: subject.endsAt,
      legStartsAt: subjectDay.startsAt,
      legEndsAt: subjectDay.endsAt,
      personId: tripAssignments.personId,
      fullName: people.fullName,
      otherTripId: trips.id,
      title: trips.title,
    })
    .from(subjectCrew)
    .innerJoin(subject, eq(subject.id, subjectCrew.tripId))
    .leftJoin(subjectDay, eq(subjectDay.tripId, subject.id))
    .innerJoin(
      tripAssignments,
      and(
        eq(tripAssignments.personId, subjectCrew.personId),
        ne(tripAssignments.tripId, subjectCrew.tripId),
      ),
    )
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(people, eq(people.id, tripAssignments.personId))
    .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, trips.id))
    .where(
      and(
        inArray(subject.id, [...tripIds]),
        eq(subject.shopId, shopId),
        // A called-off departure holds nobody's day, on either side.
        eq(subject.status, "scheduled"),
        isNull(subject.deletedAt),
        liveTrip(),
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        eq(people.shopId, shopId),
        isNull(people.deletedAt),
        windowsOverlap(legWindow(tripScheduleDays, trips), legWindow(subjectDay, subject)),
      ),
    )
    .orderBy(
      asc(people.fullName),
      asc(trips.startsAt),
      asc(trips.id),
      asc(sql`coalesce(${subjectDay.startsAt}, ${subject.startsAt})`),
    );

  // **One line per person per other departure, per subject**, and the id is
  // what dedupes — never the name. Two crew members who share a name are two
  // people to ring. The left joins repeat a row per pair of legs, which is
  // what collects the subject's legs the clash falls on.
  const byKey = new Map<string, CrewClashOnLegs>();
  for (const row of rows) {
    if (hasReturned(row.subjectEndsAt, now)) continue;
    const leg = {
      startsAt: row.legStartsAt ?? row.subjectStartsAt,
      endsAt: row.legEndsAt ?? row.subjectEndsAt,
    };
    const key = `${row.tripId}:${row.personId}:${row.otherTripId}`;
    const found = byKey.get(key);
    if (found) {
      if (!found.legs.some((known) => known.startsAt.getTime() === leg.startsAt.getTime())) {
        found.legs.push(leg);
      }
      continue;
    }
    const clash: CrewClashOnLegs = {
      personId: row.personId,
      fullName: row.fullName,
      otherTripId: row.otherTripId,
      otherTitle: row.title,
      legs: [leg],
    };
    byKey.set(key, clash);
    const list = byTrip.get(row.tripId) ?? [];
    list.push(clash);
    byTrip.set(row.tripId, list);
  }
  for (const clash of byKey.values()) {
    clash.legs.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  }
  return byTrip;
}

/**
 * **What moving this departure would ask of the people on it** (issue #1310):
 * the part of the move preview that depends on where the boat is going.
 *
 * Two lists, because they are two kinds of fact:
 *
 * - **Double-booked**: on another departure whose window overlaps, inferred
 *   from `trip_assignments`.
 * - **Away**: the crew member told the shop so (`crew_availability_blocks`,
 *   #1235). It *informs, never gates*, so the crew stay assigned and no clash
 *   appears; without this list a move onto an approved holiday would be silent.
 *
 * Over-hours is unmodelled and left alone.
 *
 * The windows are every leg, shifted by the same wall-clock delta `moveTrip`
 * applies. Why a clash is a time overlap is on `overlappingCrewDepartures`.
 * Tenancy is proved through `trips` on both sides (CR-007). Reads only.
 */
export async function crewMoveConflicts(
  db: AppDb,
  shopId: string,
  tripId: string,
  newStartsAt: Date,
  timeZone: string,
): Promise<CrewMoveConflicts> {
  const none: CrewMoveConflicts = { clashes: [], away: [] };

  // The same shift the mutation will apply, from the same function — so the
  // preview and the move cannot disagree about where the boat lands.
  const proposed = await proposedDepartureWindows(db, shopId, tripId, newStartsAt, timeZone);
  if (!proposed || proposed.length === 0) return none;

  const crewIds = await getTripCrewIds(db, shopId, tripId);
  if (crewIds.length === 0) return none;

  const [overlapping, blocks] = await Promise.all([
    // The standing-clash predicate, against the windows this move proposes.
    overlappingCrewDepartures(db, shopId, tripId, crewIds, proposed),
    // The shop-local days the move would occupy, from the earliest leg to the
    // latest — `min`/`max` rather than first and last, because
    // `trip_schedule_days` comes back in no particular order and a course
    // whose legs are stored out of sequence would otherwise ask about an
    // inverted range and match nothing.
    listCrewAvailabilityBlocks(
      db,
      shopId,
      {
        from: shopDayOf(
          new Date(Math.min(...proposed.map((day) => day.startsAt.getTime()))),
          timeZone,
        ),
        to: shopDayOf(new Date(Math.max(...proposed.map((day) => day.endsAt.getTime()))), timeZone),
      },
      "dates_only",
    ),
  ]);

  // **One line per person per other departure**, deduped on the pair and never
  // on the name (issue #1777; the shape `crewClashes` keeps): two crew members
  // may share a name, and one person can be on two other departures the
  // proposed hours both overlap. The left join also repeats a row per leg of
  // the other boat, which this collapses.
  const clashes: CrewMoveConflict[] = [];
  const seen = new Set<string>();
  for (const row of overlapping) {
    const key = `${row.personId}:${row.otherTripId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clashes.push({
      personId: row.personId,
      fullName: row.fullName,
      otherTitle: row.title,
      otherTripId: row.otherTripId,
    });
  }

  const crew = new Set(crewIds);
  // Each proposed leg on its own: a course with gaps between meeting days is
  // away-flagged only for a blackout that touches a leg, not the gap between.
  const awayIds = [
    ...new Set(
      blocks
        .filter((b) => crew.has(b.personId) && blockCoversMeetings(b, proposed, timeZone))
        .map((b) => b.personId),
    ),
  ];
  const names =
    awayIds.length === 0
      ? []
      : await db
          .select({ personId: people.id, fullName: people.fullName })
          .from(people)
          // diveday:allow-deleted-people: names for crew already assigned elsewhere.
          .where(and(eq(people.shopId, shopId), inArray(people.id, awayIds)))
          .orderBy(asc(people.fullName));

  return { clashes, away: names.map((row) => ({ ...row })) };
}

/** SQL rank of a per-trip role: captain, divemaster, instructor, other crew, then unspecified. */
const tripCrewRoleRank = (column: typeof tripAssignments.tripRole) =>
  sql`CASE ${column} WHEN 'captain' THEN 0 WHEN 'divemaster' THEN 1 WHEN 'instructor' THEN 2 WHEN 'crew' THEN 3 ELSE 4 END`;

/**
 * A trip's crew with the job each is rostered to do on it (null = not
 * specified, ADR 20260803-per-trip-crew-role). Same tenancy proof as
 * `getTripCrewIds` — through `trips`, because `trip_assignments` carries no
 * `shop_id` of its own (CR-007).
 */
export async function getTripCrewAssignments(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<{ personId: string; tripRole: TripCrewRole | null }[]> {
  const byTrip = await getTripCrewAssignmentsByTrip(db, shopId, [tripId]);
  return byTrip.get(tripId) ?? [];
}

/**
 * {@link getTripCrewAssignments} for many departures in one statement, keyed by
 * trip; a departure with no crew is absent. The series' standing-crew apply
 * compares every upcoming date at once rather than reading them one by one
 * (code review 2026-10-13, item 35).
 */
export async function getTripCrewAssignmentsByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, { personId: string; tripRole: TripCrewRole | null }[]>> {
  const byTrip = new Map<string, { personId: string; tripRole: TripCrewRole | null }[]>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      tripId: tripAssignments.tripId,
      personId: tripAssignments.personId,
      tripRole: tripAssignments.tripRole,
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(people, eq(people.id, tripAssignments.personId))
    .where(and(inArray(tripAssignments.tripId, tripIds), eq(trips.shopId, shopId), liveTrip()))
    // A bare join has no order, and the Trip page names the crew in this order,
    // so a run of captures swapped the names. The job on the boat first (captain
    // up front, unspecified last), then name, then id so namesakes hold still.
    .orderBy(asc(tripCrewRoleRank(tripAssignments.tripRole)), asc(people.fullName), asc(people.id));
  for (const { tripId, personId, tripRole } of rows) {
    const crew = byTrip.get(tripId) ?? [];
    crew.push({ personId, tripRole });
    byTrip.set(tripId, crew);
  }
  return byTrip;
}

/**
 * One entry in a crew replacement. A bare id means "this person, leave their
 * per-trip role alone"; the object form sets it, and an explicit `null` clears
 * it back to unspecified.
 */
export type TripCrewMemberInput = string | { personId: string; tripRole?: TripCrewRole | null };

function crewInputPersonId(entry: TripCrewMemberInput): string {
  return typeof entry === "string" ? entry : entry.personId;
}

/**
 * Which of these people already have a **per-person crew roll-call result** on
 * this trip — somebody stood on the deck and said, by name, whether they were
 * aboard (ADR 20260803-per-person-crew-roll-call).
 *
 * That statement is safety history, and taking the person off the crew is what
 * makes it disappear: `listTripCrew` drops them, the assigned count falls, and
 * a checkpoint that was open *because a named crew member did not come back*
 * flips to complete with their event rows still sitting in the table, read by
 * nothing. One tap, and a stated "did not come back" is gone (review 20260803,
 * D3). Divers have had the analogous guard from the start.
 *
 * `cleared` rows count. A clear is an undo of a *result*, not of the fact that
 * this person was part of the count — the audit trail is the thing being
 * protected, and it is append-only.
 */
async function crewWithRollCallHistory(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  personIds: readonly string[],
): Promise<Set<string>> {
  if (personIds.length === 0) return new Set();
  const rows = await tx
    .selectDistinct({ personId: markCrewPersonId() })
    .from(rollCallEvents)
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        crewMarks(),
        eq(rollCallEvents.tripId, tripId),
        inArray(rollCallEvents.crewPersonId, [...personIds]),
      ),
    );
  return new Set(rows.map((row) => row.personId));
}

/**
 * Replace a trip's crew. Only people with a staff role in the shop stick.
 * Proves the trip itself belongs to the shop in the same transaction as the
 * write — `trip_assignments` carries no `shop_id` of its own to lean on, so
 * without this a tripId for any shop plus a validated personId list would
 * silently rewrite another shop's crew (CR-007). Returns false, doing
 * nothing, for a tripId that isn't this shop's.
 *
 * The write is still delete-all-then-insert, which is why per-trip roles are
 * **read back inside the transaction and carried forward** for anyone who
 * stays on the crew (ADR 20260803-per-trip-crew-role). Without that, every
 * full crew edit — a surface that has nothing to do with roles — would
 * silently blank "Ana is captain of this sailing" and hand her back to the
 * supervision ratio as an in-water assistant. A caller only overwrites a role
 * by passing one.
 */
export async function setTripCrew(
  db: AppDb,
  shopId: string,
  tripId: string,
  personIds: readonly TripCrewMemberInput[],
  options: CrewChangeOptions = {},
): Promise<boolean> {
  const staff = await listStaff(db, shopId);
  const requested = personIds.filter((entry) =>
    staff.some((s) => s.person.id === crewInputPersonId(entry)),
  );
  const valid = requested.map(crewInputPersonId);
  const changed = await db.transaction(async (tx) => {
    // Shared: erasure and merge still exclude this write, and a boarding
    // capture elsewhere in the shop no longer waits for it. Crew writers and
    // plan writes serialize on the crew schedule's own lock (issue #4474).
    await lockBoardingCertificationEvidence(tx, shopId, "boarding");
    await lockCrewSchedule(tx, shopId, "crew");
    const [trip] = await tx
      .select({
        id: trips.id,
        startsAt: trips.startsAt,
        endsAt: trips.endsAt,
        courseId: trips.courseId,
      })
      .from(trips)
      .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip()))
      .limit(1)
      .for("update");
    if (!trip) return false;
    // The per-trip roles already on this trip, read before anything else needs
    // them: the course check below has to know which job each person would be
    // doing, and the delete-all-then-insert write further down has to carry
    // them forward for anyone who stays.
    const existing = await tx
      .select({
        personId: tripAssignments.personId,
        offlineIncarnation: tripAssignments.offlineIncarnation,
        tripRole: tripAssignments.tripRole,
        assignedByPersonId: tripAssignments.assignedByPersonId,
        trainingPlanInstructorPersonId: tripAssignments.trainingPlanInstructorPersonId,
        trainingPlanByPersonId: tripAssignments.trainingPlanByPersonId,
        trainingPlanAt: tripAssignments.trainingPlanAt,
      })
      .from(tripAssignments)
      .where(eq(tripAssignments.tripId, tripId));
    const existingRoles = new Map(existing.map((row) => [row.personId, row.tripRole] as const));
    const newlyAssigned = valid.filter((personId) => !existingRoles.has(personId));
    if (
      options.requireScheduledShift &&
      !(await crewHaveScheduledShifts(tx, shopId, trip, newlyAssigned))
    )
      return false;
    const existingAssigners = new Map(
      existing.map((row) => [row.personId, row.assignedByPersonId] as const),
    );
    const roleAfterChange = (entry: TripCrewMemberInput) => {
      const personId = crewInputPersonId(entry);
      const specified = typeof entry === "string" ? undefined : entry.tripRole;
      // `undefined` means the caller did not mention the role; an explicit
      // `null` clears it.
      return specified === undefined ? (existingRoles.get(personId) ?? null) : specified;
    };
    // Nobody with roll-call history on this trip can be dropped from it. The
    // divers' analogue has always been there (`deleteTrip` refuses
    // `already_sailed` when roll-call events exist); crew had none, so one
    // whole-crew edit that omitted a person who had been recorded as *not back
    // aboard* deleted their assignment, dropped them off the manifest, and
    // flipped the checkpoint to complete while their event rows sat unread
    // (review 20260803, D3). They stay on the crew list, and their count stays
    // open, until a human resolves it.
    const dropped = [...existingRoles.keys()].filter((personId) => !valid.includes(personId));
    if (
      dropped.length > 0 &&
      (await crewWithRollCallHistory(tx, shopId, tripId, dropped)).size > 0
    ) {
      return false;
    }
    if (trip.courseId) {
      const assignedIds = new Set(valid);
      // Who is doing what on *this* sailing, with the roles this very edit
      // would leave in place — never the shop-wide list alone (`countInWaterCrew`,
      // src/lib/crew-and-boats/crew-roles.ts, ADR 20260803-per-trip-crew-role). Reading
      // `person_roles` here was the sixth copy of a rule that already has one
      // home, and it let the session's only instructor be rostered onto the
      // deck as its captain while this check happily read "1 instructor"
      // (review 20260803, D8).
      const proposedCrew = requested
        .filter((entry) => assignedIds.has(crewInputPersonId(entry)))
        .map((entry) => ({
          tripRole: roleAfterChange(entry),
          shopRoles:
            staff.find((member) => member.person.id === crewInputPersonId(entry))?.roles ?? [],
        }));
      const review = reviewManifestChange({
        courseRequiresInstructor: true,
        proposedCrew,
      });
      if (review.blocking) return false;
      // The roster's claim: no `lapsedRungs`, so a lapsed rating never refuses
      // an assignment (H-20260825-staff-credentials-renewal-clock; issue #1853 narrowed only the supervision claim).
      const { instructorCount } = countInWaterCrew(proposedCrew);
      if (instructorCount === 0) return false;
      // Deliberately no ratio check here. A crew change that leaves the session
      // over its ratio is **recorded**, not refused: the manifest is a safety
      // document and must say who is actually aboard. Refusing meant an
      // instructor who called in sick stayed on the printed crew list — and at
      // the 2:1 intro ratio that is the ordinary case, not an edge one. The
      // resulting gap surfaces loudly as `over_ratio` (courseCrewGap, consumed
      // by the trip page, the staffing coverage list, and Today), and new
      // bookings are still refused at the tightened cap in `createBookingRecord`.
    }
    const days = await tx
      .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
      .from(tripScheduleDays)
      .where(eq(tripScheduleDays.tripId, tripId));
    const proposedDays =
      days.length > 0 ? days : [{ startsAt: trip.startsAt, endsAt: trip.endsAt }];
    if ((await crewBusyElsewhere(tx, shopId, tripId, valid, proposedDays)).size > 0) {
      return false;
    }
    // A helper who leaves the crew can no longer be promised to a diver. Lock
    // and clear request rows before deleting assignments, matching the helper
    // assignment transaction's request-then-assignment lock order.
    const changedPeople = [
      ...dropped,
      ...requested
        .filter(
          (entry) =>
            !existingRoles.has(crewInputPersonId(entry)) ||
            (existingRoles.get(crewInputPersonId(entry)) ?? null) !== roleAfterChange(entry),
        )
        .map(crewInputPersonId),
    ];
    await invalidateTrainingPlansForCrewChange(tx, shopId, tripId, changedPeople);
    await clearHelpRequestHelpers(tx, shopId, tripId, dropped, options.now);
    // The roles were read before the delete (`existingRoles` above), so a crew
    // edit that says nothing about roles preserves them instead of blanking
    // them.
    await tx.delete(tripAssignments).where(eq(tripAssignments.tripId, tripId));
    // Whoever came off takes "working it anyway" with them (issue #2678).
    await clearCrewAwayAcknowledgements(tx, { shopId, tripId, personIds: dropped });
    // The crew hear about it: everyone who came on, everyone who came off,
    // anyone who stayed in a different role — never the people whose place did
    // not change, and never the staffer who did it.
    await recordCrewNotices(
      tx,
      [
        ...valid
          .filter((personId) => !existingRoles.has(personId))
          .map((personId) => ({ personId, change: "assigned" as const })),
        ...dropped.map((personId) => ({ personId, change: "removed" as const })),
        ...requested
          .filter((entry) => {
            const personId = crewInputPersonId(entry);
            return (
              existingRoles.has(personId) &&
              (existingRoles.get(personId) ?? null) !== roleAfterChange(entry)
            );
          })
          .map((entry) => ({
            personId: crewInputPersonId(entry),
            change: "role_changed" as const,
          })),
      ].map((notice) => ({
        ...notice,
        shopId,
        tripId,
        actorPersonId: options.actorPersonId ?? null,
      })),
      options.now,
    );
    if (requested.length > 0) {
      await tx.insert(tripAssignments).values(
        requested.map((entry) => {
          const personId = crewInputPersonId(entry);
          const tripRole = roleAfterChange(entry);
          // Who rostered someone whose place did not change stays who did; a
          // newcomer or a new role is this staffer's doing.
          const kept = existingRoles.has(personId) && existingRoles.get(personId) === tripRole;
          const prior = existing.find((row) => row.personId === personId);
          const preservePlan =
            kept && prior && !changedPeople.includes(prior.trainingPlanInstructorPersonId ?? "");
          return {
            tripId,
            personId,
            ...(prior ? { offlineIncarnation: prior.offlineIncarnation } : {}),
            tripRole,
            trainingPlanInstructorPersonId: preservePlan
              ? prior.trainingPlanInstructorPersonId
              : null,
            trainingPlanByPersonId: preservePlan ? prior.trainingPlanByPersonId : null,
            trainingPlanAt: preservePlan ? prior.trainingPlanAt : null,
            assignedByPersonId: kept
              ? (existingAssigners.get(personId) ?? null)
              : (options.actorPersonId ?? null),
          };
        }),
      );
    }
    return true;
  });
  // Who is crewing is on the manifest, so a swap is a manifest change (ADR
  // 20260804-manifest-web-push). Outside the transaction above, and only on a
  // real change: this fans out to a push service, and a refused assignment
  // (unknown staff, a scheduling conflict) changed nothing worth waking a
  // phone for.
  if (changed) {
    await publishManifestEvent(db, shopId, tripId);
    // Late news goes now, not on the hour (`flushUrgentCrewNotices`).
    await flushUrgentCrewNotices(db, { shopId, tripIds: [tripId], now: options.now });
  }
  return changed;
}

/**
 * Which of these people are already crewing another live departure whose hours
 * meet any of `days` — the conflict `setTripCrew` refuses, and the one
 * `seatStandingCrew` leaves a person off a new date for. One query, one
 * predicate (`windowsOverlap` over `legWindow`, src/db/trips/trips-clashes.ts), so a
 * refusal here and a warning on the staffing week cannot disagree about the
 * same pair of departures.
 */
export async function crewBusyElsewhere(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  personIds: readonly string[],
  days: readonly { startsAt: Date; endsAt: Date }[],
): Promise<Set<string>> {
  if (personIds.length === 0 || days.length === 0) return new Set();
  const rows = await tx
    .selectDistinct({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, trips.id))
    .where(
      and(
        liveTrip(),
        eq(trips.shopId, shopId),
        // A called-off departure holds nobody's day, as in
        // `overlappingCrewDepartures` (review 2b, 2026-10-12).
        eq(trips.status, "scheduled"),
        ne(trips.id, tripId),
        inArray(tripAssignments.personId, [...personIds]),
        or(...days.map((day) => windowsOverlap(legWindow(tripScheduleDays, trips), day))),
      ),
    );
  return new Set(rows.map((row) => row.personId));
}

/**
 * **A repeating trip's standing crew, seated on a date the horizon roll just
 * made** (`trip_series_crew`, ADR 20260810-open-ended-recurring-trips,
 * addendum 2026-10-12). Called inside the roll's transaction, on a departure
 * that has no crew yet.
 *
 * Nothing about the crew is assumed from the date it was copied from; each
 * person is asked again of *this* date:
 *
 * - **Still on the staff.** Somebody who has left the shop is not rostered.
 * - **Free in these hours.** A person already crewing another departure that
 *   overlaps this one is left off this date only — the same conflict
 *   `setTripCrew` refuses, through the same predicate. The date then shows the
 *   shortfall the staffing week and Today already read, per date.
 * - **A course session keeps an instructor.** If the people left would give a
 *   course session no instructor, nobody is seated, exactly as `setTripCrew`
 *   would refuse that crew; the session's own "no instructor" gap says so.
 *
 * Ratios are not checked here because no write door checks them: an over-ratio
 * crew is recorded and surfaced as `over_ratio`, never refused (see this
 * module's header). Every crew member seated is told, in their next crew digest.
 *
 * Returns who was seated.
 */
export async function seatStandingCrew(
  tx: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    courseSession: boolean;
    days: readonly { startsAt: Date; endsAt: Date }[];
    crew: readonly { personId: string; tripRole: TripCrewRole | null }[];
    now?: Date;
  },
): Promise<string[]> {
  if (input.crew.length === 0) return [];
  const roleRows = await tx
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .innerJoin(people, eq(people.id, personRoles.personId))
    .where(
      and(
        eq(people.shopId, input.shopId),
        isNull(people.deletedAt),
        inArray(
          personRoles.personId,
          input.crew.map((member) => member.personId),
        ),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    );
  const shopRoles = new Map<string, string[]>();
  for (const row of roleRows) {
    shopRoles.set(row.personId, [...(shopRoles.get(row.personId) ?? []), row.role]);
  }
  const staff = input.crew.filter((member) => shopRoles.has(member.personId));
  // Crew writers' own lock, so a crew edit committing beside this roll is
  // read by the overlap check below (issue #4474).
  await lockCrewSchedule(tx, input.shopId, "crew");
  const busy = await crewBusyElsewhere(
    tx,
    input.shopId,
    input.tripId,
    staff.map((member) => member.personId),
    input.days,
  );
  const onShift = await crewWithScheduledShifts(
    tx,
    input.shopId,
    input.days,
    staff.map((member) => member.personId),
  );
  const seated = staff.filter(
    (member) => !busy.has(member.personId) && onShift.has(member.personId),
  );
  if (seated.length === 0) return [];
  if (input.courseSession) {
    const proposedCrew = seated.map((member) => ({
      tripRole: member.tripRole,
      shopRoles: shopRoles.get(member.personId) ?? [],
    }));
    if (
      reviewManifestChange({ courseRequiresInstructor: true, proposedCrew }).blocking ||
      countInWaterCrew(proposedCrew).instructorCount === 0
    ) {
      return [];
    }
  }
  await tx.insert(tripAssignments).values(
    seated.map((member) => ({
      tripId: input.tripId,
      personId: member.personId,
      tripRole: member.tripRole,
    })),
  );
  await recordCrewNotices(
    tx,
    seated.map((member) => ({
      shopId: input.shopId,
      tripId: input.tripId,
      personId: member.personId,
      change: "assigned" as const,
      actorPersonId: null,
    })),
    input.now,
  );
  return seated.map((member) => member.personId);
}

/**
 * Who is making a crew change, so the crew hear about it and the staffer who
 * made it does not (ADR 20261009-crew-hear-about-their-boats). Every staff
 * surface passes its session's person; omitted, nobody is excluded.
 */
export type CrewChangeOptions = {
  actorPersonId?: string | null;
  now?: Date;
  /** Advance scheduling, not operational evidence. */
  requireScheduledShift?: boolean;
};

export type TripCrewChange = {
  personId: string;
  operation: "assign" | "unassign";
  /**
   * The job this person is doing on this trip (ADR
   * 20260803-per-trip-crew-role). Omit to leave an existing assignment's role
   * untouched; pass `null` to clear it back to unspecified. Ignored on
   * `unassign`, which removes the row and its role with it.
   */
  tripRole?: TripCrewRole | null;
};

/**
 * Why a crew change was turned down, when the reason is one a staffer at a dock
 * can do something about.
 *
 * **`crew_clash` is the only refusal whose fix is not "try again"** (issue
 * #1695, dive-domain-expert review 2026-09-12). The person being assigned is
 * already rostered on another departure whose hours overlap this one, which is
 * the same physical impossibility `crewClashes` reports a departure already
 * standing in — and the panel that now explains that state in exact words told
 * the staffer who tried to *create* it that their connection was bad. The next
 * move at a dock is to tap again, or to go and widen the other departure's
 * hours until it sticks, which manufactures the very state the read exists to
 * report.
 *
 * Everything else is `refused` deliberately, and stays one word: the course
 * rules, the roll-call history guard, an unknown person, another shop's trip. A
 * refusal code per branch is a vocabulary to keep in step with a message
 * bundle, and none of those four has a sentence a staffer would act on
 * differently.
 */
export type TripCrewRefusal = "crew_clash" | "refused";

/** What one crew change did, and — when it did nothing — why. */
export type TripCrewOutcome = { ok: true } | { ok: false; refusal: TripCrewRefusal };

/**
 * Apply one crew assignment change without replacing concurrent assignments,
 * and say **why** when it applies nothing. The trip and person are both
 * tenant-checked inside the transaction.
 *
 * `changeTripCrew` below is the boolean view of this one: the whole
 * transaction lives here, so there is exactly one copy of the guards and a
 * caller that only needs to know whether anything changed is not paying for a
 * second write path.
 *
 * **Unassign is refused for anybody who has a per-person crew roll-call result
 * on this trip** (`crewWithRollCallHistory`). Removing them would delete the
 * assignment their result hangs off, drop them from the manifest, and let a
 * checkpoint that is open *because a named crew member did not come back* read
 * complete.
 *
 * Unassign-then-reassign does **not** preserve `trip_role` — the row and its
 * role go together, and the re-assign lands whatever role the caller names (so
 * `undefined` lands `null`, "unspecified"). That is why the trip's crew section
 * ships a role picker: the fix for a mis-tap is to set the role again, in the
 * UI, rather than a value nobody can reach without SQL (review 20260803, D4/D5).
 */
/**
 * How many departures this person is crew on that are not home yet, in this
 * shop: still ahead, or sailed and out. Removing a person takes them off every
 * crew picker and away from sign-in (`livePerson()`), but an assignment
 * already on a boat stays where it is, on the manifest and in the crew ratio;
 * and every roll-call writer refuses someone removed, so crew still aboard
 * could not be counted back in. The diver record's Remove refuses while this
 * is above zero. "Home" is `hasReturned` (`src/lib/trips/trips.ts`): the scheduled
 * return plus the departure buffer.
 */
export async function countCrewDeparturesNotHome(
  db: DbExecutor,
  shopId: string,
  personId: string,
  now: Date = nowDate(),
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(distinct ${trips.id})::int` })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(tripAssignments.personId, personId),
        liveTrip(),
        ne(trips.status, "cancelled"),
        // Not `hasReturned`: due home, plus the buffer, still ahead of now.
        sql`${trips.endsAt} > ${new Date(now.getTime() - DEPARTURE_BUFFER_MS)}`,
      ),
    );
  return row?.count ?? 0;
}

/**
 * Whether a course session's crew, as a change would leave it, still has an
 * instructor in the water: the one definition (`countInWaterCrew`,
 * src/lib/crew-and-boats/crew-roles.ts) with the per-trip roles the change leaves in place,
 * never `person_roles` alone (review 20260803, D8). Ratio is deliberately not
 * asked: an over-ratio crew is recorded and surfaced as `over_ratio`.
 */
async function courseCrewKeepsInstructor(
  tx: DbExecutor,
  proposedRoles: ReadonlyMap<string, TripCrewRole | null>,
): Promise<boolean> {
  const roles = proposedRoles.size
    ? await tx
        .select({ personId: personRoles.personId, role: personRoles.role })
        .from(personRoles)
        .where(inArray(personRoles.personId, [...proposedRoles.keys()]))
    : [];
  const roleSets = new Map<string, string[]>();
  for (const role of roles) {
    const personRolesForMember = roleSets.get(role.personId) ?? [];
    personRolesForMember.push(role.role);
    roleSets.set(role.personId, personRolesForMember);
  }
  const proposedCrew = [...proposedRoles].map(([personId, tripRole]) => ({
    tripRole,
    shopRoles: roleSets.get(personId) ?? [],
  }));
  if (reviewManifestChange({ courseRequiresInstructor: true, proposedCrew }).blocking) return false;
  // The roster's claim, as in `setTripCrew` (H-20260825-staff-credentials-renewal-clock, issue #1853).
  return countInWaterCrew(proposedCrew).instructorCount > 0;
}

export async function changeTripCrewOutcome(
  db: AppDb,
  shopId: string,
  tripId: string,
  change: TripCrewChange,
  options: CrewChangeOptions = {},
): Promise<TripCrewOutcome> {
  const outcome = await db.transaction(async (tx): Promise<TripCrewOutcome> => {
    // Shared, then the crew schedule's own lock, as in `setTripCrew` above.
    await lockBoardingCertificationEvidence(tx, shopId, "boarding");
    await lockCrewSchedule(tx, shopId, "crew");
    const [eligible] = await tx
      .select({ personId: people.id })
      .from(people)
      .innerJoin(personRoles, eq(personRoles.personId, people.id))
      .innerJoin(trips, eq(trips.id, tripId))
      .where(
        and(
          eq(trips.shopId, shopId),
          eq(people.shopId, shopId),
          eq(people.id, change.personId),
          // A removed person cannot be put on a boat, but must still be
          // takeable off one they were already crewing.
          change.operation === "assign" ? livePerson() : undefined,
          inArray(personRoles.role, [...STAFF_ROLES]),
        ),
      )
      .limit(1);
    if (!eligible) return { ok: false, refusal: "refused" };

    const [targetTrip] = await tx
      .select({
        id: trips.id,
        startsAt: trips.startsAt,
        endsAt: trips.endsAt,
        courseId: trips.courseId,
      })
      .from(trips)
      .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip()))
      .limit(1)
      .for("update");
    if (!targetTrip) return { ok: false, refusal: "refused" };
    if (
      options.requireScheduledShift &&
      change.operation === "assign" &&
      !(await crewHaveScheduledShifts(tx, shopId, targetTrip, [change.personId]))
    )
      return { ok: false, refusal: "refused" };
    // Nobody with per-person roll-call history on this trip is removable — the
    // same guard `setTripCrew` applies, checked before the course rules so the
    // refusal reason cannot depend on whether the trip happens to be a course
    // (review 20260803, D3).
    if (
      change.operation === "unassign" &&
      (await crewWithRollCallHistory(tx, shopId, tripId, [change.personId])).size > 0
    ) {
      return { ok: false, refusal: "refused" };
    }

    if (targetTrip.courseId) {
      const current = await tx
        .select({
          personId: tripAssignments.personId,
          tripRole: tripAssignments.tripRole,
        })
        .from(tripAssignments)
        .where(eq(tripAssignments.tripId, tripId));
      const proposedRoles = new Map(current.map((row) => [row.personId, row.tripRole] as const));
      if (change.operation === "assign") {
        proposedRoles.set(
          change.personId,
          // Omitting the role on an assign means "leave it as it is", which for
          // a person who is not on the crew yet is "unspecified".
          change.tripRole === undefined
            ? (proposedRoles.get(change.personId) ?? null)
            : change.tripRole,
        );
      } else {
        proposedRoles.delete(change.personId);
      }
      if (!(await courseCrewKeepsInstructor(tx, proposedRoles))) {
        return { ok: false, refusal: "refused" };
      }
      // No ratio check — same reason as `setTripCrew` above: pulling a crew
      // member who is not on the boat must always be recordable, even when it
      // leaves the session over ratio. The `over_ratio` advisory is the nudge;
      // the booking gate still holds the line on new seats.
    }

    if (change.operation === "assign") {
      const proposedDays = await tx
        .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
        .from(tripScheduleDays)
        .where(eq(tripScheduleDays.tripId, tripId))
        .orderBy(asc(tripScheduleDays.dayNumber));
      const effectiveDays =
        proposedDays.length > 0
          ? proposedDays
          : await tx
              .select({ startsAt: trips.startsAt, endsAt: trips.endsAt })
              .from(trips)
              .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip()))
              .limit(1);
      const conflict = await tx
        .select({ personId: tripAssignments.personId })
        .from(tripAssignments)
        .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
        .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, trips.id))
        .where(
          and(
            liveTrip(),
            eq(trips.shopId, shopId),
            ne(trips.id, tripId),
            eq(tripAssignments.personId, change.personId),
            // The one overlap predicate every clash reader shares
            // (src/db/trips/trips-clashes.ts), so a refusal here and a warning there
            // cannot disagree about the same pair of departures.
            or(
              ...effectiveDays.map((day) =>
                windowsOverlap(legWindow(tripScheduleDays, trips), day),
              ),
            ),
          ),
        )
        .limit(1);
      // **The one refusal that carries its own name.** Same predicate, same
      // vocabulary as the standing clash this panel now reports (`crewClashes`
      // above): one person, two hulls, these same hours.
      if (conflict.length > 0) return { ok: false, refusal: "crew_clash" };
      const [already] = await tx
        .select({ personId: tripAssignments.personId, tripRole: tripAssignments.tripRole })
        .from(tripAssignments)
        .where(
          and(eq(tripAssignments.tripId, tripId), eq(tripAssignments.personId, change.personId)),
        )
        .limit(1);
      // Put on the boat, or — already aboard — given a different job on it.
      // The same role again is nothing new.
      const news = !already
        ? ("assigned" as const)
        : change.tripRole !== undefined && change.tripRole !== already.tripRole
          ? ("role_changed" as const)
          : null;
      if (news) {
        await invalidateTrainingPlansForCrewChange(tx, shopId, tripId, [change.personId]);
        await recordCrewNotices(
          tx,
          [
            {
              shopId,
              tripId,
              personId: change.personId,
              change: news,
              actorPersonId: options.actorPersonId ?? null,
            },
          ],
          options.now,
        );
      }
      const insert = tx.insert(tripAssignments).values({
        tripId,
        personId: change.personId,
        tripRole: change.tripRole ?? null,
        assignedByPersonId: options.actorPersonId ?? null,
      });
      // Assign is idempotent, so an already-assigned person hits the conflict
      // path — which is exactly where a *role change* on an existing
      // assignment arrives. `onConflictDoNothing` alone would accept the call,
      // return true, and silently keep the old role (ADR
      // 20260803-per-trip-crew-role). Only a caller that actually named a role
      // writes one; omitting it still means "leave it as it is".
      await (change.tripRole === undefined
        ? insert.onConflictDoNothing()
        : insert.onConflictDoUpdate({
            target: [tripAssignments.tripId, tripAssignments.personId],
            // A new job is this staffer's doing, as a new seat is.
            set: {
              tripRole: change.tripRole,
              assignedByPersonId: sql`case when ${tripAssignments.tripRole} is distinct from excluded.trip_role then excluded.assigned_by_person_id else ${tripAssignments.assignedByPersonId} end`,
            },
          }));
    } else {
      // Clear the promise before deleting the crew row. Help-request assignment
      // locks the request before sharing the crew row, so this keeps one lock
      // order and avoids a crew-change/assignment deadlock.
      await invalidateTrainingPlansForCrewChange(tx, shopId, tripId, [change.personId]);
      await clearHelpRequestHelpers(tx, shopId, tripId, [change.personId], options.now);
      const removed = await tx
        .delete(tripAssignments)
        .where(
          and(eq(tripAssignments.tripId, tripId), eq(tripAssignments.personId, change.personId)),
        )
        .returning({ personId: tripAssignments.personId });
      if (removed.length > 0) {
        await clearCrewAwayAcknowledgements(tx, { shopId, tripId, personIds: [change.personId] });
        await recordCrewNotices(
          tx,
          [
            {
              shopId,
              tripId,
              personId: change.personId,
              change: "removed",
              actorPersonId: options.actorPersonId ?? null,
            },
          ],
          options.now,
        );
      }
    }
    return { ok: true };
  });
  // Late news goes now, not on the hour (`flushUrgentCrewNotices`).
  if (outcome.ok) await flushUrgentCrewNotices(db, { shopId, tripIds: [tripId], now: options.now });
  return outcome;
}

/**
 * A crew member taken off the departure can no longer be the promised helper:
 * an acknowledged request goes back to the desk. A handled request keeps who
 * helped, because that is the record; undoing it with the helper off the
 * crew sends the request back to the desk (`undoHelpRequestCompletion`).
 */
async function clearHelpRequestHelpers(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  personIds: readonly string[],
  now?: Date,
): Promise<void> {
  if (personIds.length === 0) return;
  await tx
    .update(tripHelpRequests)
    .set({
      revision: sql`${tripHelpRequests.revision} + 1`,
      status: "requested",
      acknowledgedAt: null,
      handledAt: null,
      helperPersonId: null,
      resolvedByPersonId: null,
      updatedAt: now ?? nowDate(),
    })
    .where(
      and(
        eq(tripHelpRequests.shopId, shopId),
        eq(tripHelpRequests.tripId, tripId),
        inArray(tripHelpRequests.helperPersonId, [...personIds]),
        eq(tripHelpRequests.status, "acknowledged"),
      ),
    );
}

/**
 * Apply one crew assignment change, as a plain did-it-change answer.
 *
 * The boolean view of {@link changeTripCrewOutcome} — every guard, every
 * refusal and the transaction itself are that function's, so the two can never
 * drift. Callers with nothing to say about *why* a change was turned down keep
 * using this; the trip's Crew panel takes the outcome, because "you cannot put
 * this person on two boats at once" and "that didn't reach the server" are
 * different sentences and only one of them is worth tapping again over.
 */
export async function changeTripCrew(
  db: AppDb,
  shopId: string,
  tripId: string,
  change: TripCrewChange,
  options: CrewChangeOptions = {},
): Promise<boolean> {
  return (await changeTripCrewOutcome(db, shopId, tripId, change, options)).ok;
}

/** Why a crew move was turned down: the assign refusals, plus the two only a move has. */
export type CrewMoveRefusal =
  | TripCrewRefusal
  | "not_on_crew"
  | "same_departure"
  /** Either boat has left: who crewed it is a record by then, not a plan. */
  | "departed";

export type CrewMoveOutcome = { ok: true } | { ok: false; refusal: CrewMoveRefusal };

/**
 * **Move one crew member from one departure to another in one step** (issues
 * #4258, #4474): off the first and onto the second, keeping their job aboard,
 * or neither.
 *
 * Every guard the two separate taps would ask, in one transaction:
 * - both departures this shop's, live, and locked `FOR UPDATE` in id order (the
 *   order `moveBooking` takes), so two moves crossing between the same pair
 *   never hold one each;
 * - the person this shop's live staff and on the first crew;
 * - nobody with per-person roll-call history leaves a departure;
 * - a course session keeps an instructor on both sides;
 * - **the crew clash**: the person's other assignments, read under the crew
 *   schedule's lock (`lockCrewSchedule`), may not overlap the second
 *   departure's hours. Leaving the first is the point of the move, so it is
 *   never the clash.
 *
 * Boarding captures never take the crew schedule's lock, and the evidence lock
 * is shared, so a roll-call tap or a dock observation never waits on a move.
 *
 * Each crew hears it as the two taps would say it (a removed and an assigned
 * notice), both manifests are pushed, and both trails record it. Clashes in
 * which the person also holds a seat are information, read after the commit by
 * the caller (`personClashesAfterMove`), never a refusal.
 */
export async function moveTripCrewMember(
  db: AppDb,
  shopId: string,
  input: { personId: string; fromTripId: string; toTripId: string },
  options: CrewChangeOptions = {},
): Promise<CrewMoveOutcome> {
  const { personId, fromTripId, toTripId } = input;
  if (fromTripId === toTripId) return { ok: false, refusal: "same_departure" };
  const outcome = await db.transaction(async (tx): Promise<CrewMoveOutcome> => {
    await lockBoardingCertificationEvidence(tx, shopId, "boarding");
    await lockCrewSchedule(tx, shopId, "crew");
    const lockTrip = (id: string) =>
      tx
        .select({
          id: trips.id,
          startsAt: trips.startsAt,
          endsAt: trips.endsAt,
          courseId: trips.courseId,
          status: trips.status,
        })
        .from(trips)
        .where(and(eq(trips.id, id), eq(trips.shopId, shopId), liveTrip()))
        .limit(1)
        .for("update");
    const [first] = await lockTrip(fromTripId < toTripId ? fromTripId : toTripId);
    const [second] = await lockTrip(fromTripId < toTripId ? toTripId : fromTripId);
    const from = first?.id === fromTripId ? first : second;
    const to = first?.id === toTripId ? first : second;
    if (!from || !to || to.status !== "scheduled") return { ok: false, refusal: "refused" };
    const now = options.now ?? nowDate();
    if (hasSailed(from.startsAt, now) || hasSailed(to.startsAt, now)) {
      return { ok: false, refusal: "departed" };
    }

    const [eligible] = await tx
      .select({ personId: people.id })
      .from(people)
      .innerJoin(personRoles, eq(personRoles.personId, people.id))
      .where(
        and(
          eq(people.shopId, shopId),
          eq(people.id, personId),
          livePerson(),
          inArray(personRoles.role, [...STAFF_ROLES]),
        ),
      )
      .limit(1);
    if (!eligible) return { ok: false, refusal: "refused" };

    const crewOf = (tripId: string) =>
      tx
        .select({ personId: tripAssignments.personId, tripRole: tripAssignments.tripRole })
        .from(tripAssignments)
        .where(eq(tripAssignments.tripId, tripId));
    const [fromCrew, toCrew] = [await crewOf(from.id), await crewOf(to.id)];
    const moving = fromCrew.find((row) => row.personId === personId);
    if (!moving) return { ok: false, refusal: "not_on_crew" };
    if (toCrew.some((row) => row.personId === personId)) return { ok: false, refusal: "refused" };
    if ((await crewWithRollCallHistory(tx, shopId, from.id, [personId])).size > 0) {
      return { ok: false, refusal: "refused" };
    }
    if (from.courseId) {
      const left = new Map(fromCrew.map((row) => [row.personId, row.tripRole] as const));
      left.delete(personId);
      if (!(await courseCrewKeepsInstructor(tx, left))) return { ok: false, refusal: "refused" };
    }
    if (to.courseId) {
      const joined = new Map(toCrew.map((row) => [row.personId, row.tripRole] as const));
      joined.set(personId, moving.tripRole);
      if (!(await courseCrewKeepsInstructor(tx, joined))) return { ok: false, refusal: "refused" };
    }

    const days = await tx
      .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
      .from(tripScheduleDays)
      .where(eq(tripScheduleDays.tripId, to.id));
    const windows = days.length > 0 ? days : [{ startsAt: to.startsAt, endsAt: to.endsAt }];
    const [clash] = await tx
      .select({ tripId: trips.id })
      .from(tripAssignments)
      .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
      .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, trips.id))
      .where(
        and(
          liveTrip(),
          eq(trips.shopId, shopId),
          eq(trips.status, "scheduled"),
          ne(trips.id, to.id),
          ne(trips.id, from.id),
          eq(tripAssignments.personId, personId),
          or(...windows.map((day) => windowsOverlap(legWindow(tripScheduleDays, trips), day))),
        ),
      )
      .limit(1);
    if (clash) return { ok: false, refusal: "crew_clash" };

    // Off the first boat: its promises go with them, as an unassign clears them.
    await invalidateTrainingPlansForCrewChange(tx, shopId, from.id, [personId]);
    await clearHelpRequestHelpers(tx, shopId, from.id, [personId], options.now);
    await tx
      .delete(tripAssignments)
      .where(and(eq(tripAssignments.tripId, from.id), eq(tripAssignments.personId, personId)));
    await clearCrewAwayAcknowledgements(tx, { shopId, tripId: from.id, personIds: [personId] });
    // Onto the second, in the same job.
    await invalidateTrainingPlansForCrewChange(tx, shopId, to.id, [personId]);
    await tx.insert(tripAssignments).values({
      tripId: to.id,
      personId,
      tripRole: moving.tripRole,
      assignedByPersonId: options.actorPersonId ?? null,
    });
    const actorPersonId = options.actorPersonId ?? null;
    await recordCrewNotices(
      tx,
      [
        { shopId, tripId: from.id, personId, change: "removed" as const, actorPersonId },
        { shopId, tripId: to.id, personId, change: "assigned" as const, actorPersonId },
      ],
      options.now,
    );
    return { ok: true };
  });
  if (outcome.ok) {
    await publishManifestEvent(db, shopId, fromTripId);
    await publishManifestEvent(db, shopId, toTripId);
    await flushUrgentCrewNotices(db, { shopId, tripIds: [fromTripId, toTripId], now: options.now });
  }
  return outcome;
}

/** The crew assigned to each of these trips, in one query, grouped by trip. */
export async function tripCrewByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, Array<{ id: string; name: string }>>> {
  if (tripIds.length === 0) return new Map();
  const rows = await db
    .select({ tripId: tripAssignments.tripId, personId: people.id, name: people.fullName })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(people, eq(people.id, tripAssignments.personId))
    .where(and(eq(trips.shopId, shopId), inArray(tripAssignments.tripId, tripIds), liveTrip()))
    .orderBy(asc(people.fullName));
  const byTrip = new Map<string, Array<{ id: string; name: string }>>();
  for (const row of rows) {
    const list = byTrip.get(row.tripId) ?? [];
    list.push({ id: row.personId, name: row.name });
    byTrip.set(row.tripId, list);
  }
  return byTrip;
}

/** A departure a crew member here could be moved to, as the crew panel lists it. */
export type CrewMoveTarget = { id: string; title: string; startsAt: Date };

/**
 * **Where a crew member here could go instead** (issue #4474): this shop's
 * other live, scheduled departures in the same window (`from`..`to`, the shop
 * day the caller worked out in the shop's zone) that have not left yet.
 * `moveTripCrewMember` is still the gate: a clash or a roll-call history is
 * refused there, so this list only saves a staffer scrolling the week.
 */
export async function listCrewMoveTargets(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  window: { from: Date; to: Date },
  now: Date = nowDate(),
): Promise<CrewMoveTarget[]> {
  const rows = await db
    .select({ id: trips.id, title: trips.title, startsAt: trips.startsAt })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        liveTrip(),
        eq(trips.status, "scheduled"),
        ne(trips.id, tripId),
        gte(trips.startsAt, window.from),
        lt(trips.startsAt, window.to),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(20);
  return rows.filter((row) => !hasSailed(row.startsAt, now));
}
