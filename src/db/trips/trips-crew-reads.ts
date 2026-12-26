import { and, asc, countDistinct, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asBoolean } from "@/db/platform/sql-values";
import {
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
} from "@/db/schema";
import { mayCrew, STAFF_ROLES } from "@/lib/accounts/authz";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";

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
 * The columns of a staff member every `listStaff` caller reads, and no more.
 * A person row also carries contact details,
 * a date of birth, an emergency contact and insurance; none of the callers
 * (Today's queue, the trip overview, staffing, the crew pickers) renders
 * them, and the compiler is what proves it - a caller reaching for a dropped
 * column does not type-check.
 */
const staffPersonColumns = {
  id: peopleWithRemoved.id,
  fullName: peopleWithRemoved.fullName,
  staffPhotoPath: peopleWithRemoved.staffPhotoPath,
  spokenLanguages: peopleWithRemoved.spokenLanguages,
  crewPublicConsentAt: peopleWithRemoved.crewPublicConsentAt,
  crewPublicName: peopleWithRemoved.crewPublicName,
};

/** One staff member as {@link listStaff} returns them. */
export type StaffPerson = {
  [K in Exclude<
    keyof typeof staffPersonColumns,
    "staffPhotoPath"
  >]: (typeof peopleWithRemoved.$inferSelect)[K];
} & { staffPhotoPath?: string | null };

/** All people holding at least one staff role in the shop, with their roles. */
export async function listStaff(
  db: DbExecutor,
  shopId: string,
): Promise<{ person: StaffPerson; roles: string[] }[]> {
  const rows = await db
    .select({ person: staffPersonColumns, role: personRoles.role })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        isNull(peopleWithRemoved.deletedAt),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    )
    // Name, then id so two namesakes keep their places between loads, then the
    // role enum's own order (most senior first) so each person's roles do too
    .orderBy(asc(peopleWithRemoved.fullName), asc(peopleWithRemoved.id), asc(personRoles.role));
  const byId = new Map<string, { person: StaffPerson; roles: string[] }>();
  for (const { person, role } of rows) {
    const entry = byId.get(person.id) ?? { person, roles: [] };
    entry.roles.push(role);
    byId.set(person.id, entry);
  }
  return [...byId.values()];
}

export async function listCrewableStaff(db: DbExecutor, shopId: string) {
  return (await listStaff(db, shopId)).filter((member) => mayCrew(member.roles));
}

/** SQL rank of a per-trip role: captain, divemaster, instructor, other crew, then unspecified. */
const tripCrewRoleRank = (column: typeof tripAssignments.tripRole) =>
  sql`CASE ${column} WHEN 'captain' THEN 0 WHEN 'divemaster' THEN 1 WHEN 'instructor' THEN 2 WHEN 'crew' THEN 3 ELSE 4 END`;

type RosteredCrew = {
  personId: string;
  tripRole: TripCrewRole | null;
  coverAsked?: true;
  emailFailed?: true;
};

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
): Promise<RosteredCrew[]> {
  const byTrip = await getTripCrewAssignmentsByTrip(db, shopId, [tripId]);
  return byTrip.get(tripId) ?? [];
}

const latestEmailFailed =
  sql`coalesce((select told.outcome = 'failed' from crew_notices told where told.shop_id = ${trips.shopId} and told.trip_id = ${tripAssignments.tripId} and told.person_id = ${tripAssignments.personId} and told.outcome in ('sent', 'failed') order by told.seq desc limit 1), false)`.mapWith(
    asBoolean,
  );

/**
 * {@link getTripCrewAssignments} for many departures in one statement, keyed by
 * trip; a departure with no crew is absent. The series' standing-crew apply
 * compares every upcoming date at once rather than reading them one by one.
 */
export async function getTripCrewAssignmentsByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, RosteredCrew[]>> {
  const byTrip = new Map<string, RosteredCrew[]>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      tripId: tripAssignments.tripId,
      personId: tripAssignments.personId,
      tripRole: tripAssignments.tripRole,
      coverAskedAt: tripAssignments.coverAskedAt,
      emailFailed: latestEmailFailed,
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .where(and(inArray(tripAssignments.tripId, tripIds), eq(trips.shopId, shopId)))
    // A bare join has no order, and the Trip page names the crew in this order,
    // so a run of captures swapped the names. The job on the boat first (captain
    // up front, unspecified last), then name, then id so namesakes hold still.
    .orderBy(
      asc(tripCrewRoleRank(tripAssignments.tripRole)),
      asc(peopleWithRemoved.fullName),
      asc(peopleWithRemoved.id),
    );
  for (const { tripId, personId, tripRole, coverAskedAt, emailFailed } of rows) {
    const crew = byTrip.get(tripId) ?? [];
    crew.push({
      personId,
      tripRole,
      ...(coverAskedAt ? { coverAsked: true as const } : {}),
      ...(emailFailed ? { emailFailed: true as const } : {}),
    });
    byTrip.set(tripId, crew);
  }
  return byTrip;
}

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
 * UI, rather than a value nobody can reach without SQL (D4/D5).
 */
/**
 * How many departures this person is crew on that are not home yet, in this
 * shop: still ahead, or sailed and out. Removing a person takes them off every
 * crew picker and away from sign-in (the `people` view), but an assignment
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
    .select({ count: countDistinct(trips.id) })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(tripAssignments.personId, personId),
        ne(trips.status, "cancelled"),
        // Not `hasReturned`: due home, plus the buffer, still ahead of now.
        sql`${trips.endsAt} > ${new Date(now.getTime() - DEPARTURE_BUFFER_MS)}`,
      ),
    );
  return row?.count ?? 0;
}

/** The crew assigned to each of these trips, in one query, grouped by trip. */
export async function tripCrewByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, Array<{ id: string; name: string }>>> {
  if (tripIds.length === 0) return new Map();
  const rows = await db
    .select({
      tripId: tripAssignments.tripId,
      personId: peopleWithRemoved.id,
      name: peopleWithRemoved.fullName,
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .where(and(eq(trips.shopId, shopId), inArray(tripAssignments.tripId, tripIds)))
    .orderBy(asc(peopleWithRemoved.fullName));
  const byTrip = new Map<string, Array<{ id: string; name: string }>>();
  for (const row of rows) {
    const list = byTrip.get(row.tripId) ?? [];
    list.push({ id: row.personId, name: row.name });
    byTrip.set(row.tripId, list);
  }
  return byTrip;
}
