import { and, asc, eq, exists, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  crewMarks,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
} from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import type { ManifestCrewMember } from "@/lib/boarding/manifest-types";
import { effectiveCrewRoles, standingRatingsBesideJob } from "@/lib/crew-and-boats/crew-roles";

/**
 * "Is this person on this trip's crew?", as one SQL condition, so the crew
 * **list** and the roll-call **subject** check can never answer it differently.
 * That is the D11 finding restated in both directions: a
 * result must never exist about somebody the head count cannot see, *and*
 * somebody the head count is counting must never vanish out from under a
 * result already recorded about them.
 *
 * Assigned to the trip, and either **holding a staff role now** or **already
 * carrying a roll-call result on this trip**.
 *
 * The second clause is the safety one. `removeStaffMember`, `setStaffRoles`,
 * and `anonymizeDiver` all delete a person's `person_roles` rows, and none of
 * them touches `trip_assignments` — so a staff-role-only rule dropped a
 * divemaster from *every* trip they had ever crewed the moment they left the
 * shop. A checkpoint held open **because they did not come back** then read
 * complete, with their crew marks still sitting there unread
 *. Employment ends; who was on the boat that day
 * does not change, and the manifest is a record of the second thing.
 *
 * `changeTripCrew` already refuses to *unassign* somebody with a result, so
 * the assignment this leans on is durable. This closes the other door.
 *
 * "Carrying a result" is **any** event, a `cleared` undo included. Somebody
 * whose latest event is a clear reads as awaiting and holds the checkpoint
 * open — the fail-closed direction, and the deliberate choice: the cost is a
 * row a human has to call, and the alternative is a person disappearing.
 */
export function isOnTripCrew(db: DbExecutor, shopId: string, tripId: string) {
  return or(
    isNotNull(personRoles.role),
    exists(
      db
        .select({ present: sql`1` })
        .from(crewMarks)
        .where(
          and(
            eq(crewMarks.shopId, shopId),
            eq(crewMarks.tripId, tripId),
            eq(crewMarks.crewPersonId, tripAssignments.personId),
          ),
        ),
    ),
  );
}

export async function listTripCrew(db: DbExecutor, shopId: string, tripId: string) {
  const rows = await db
    .select({
      person: peopleWithRemoved,
      tripRole: tripAssignments.tripRole,
      role: personRoles.role,
    })
    .from(tripAssignments)
    // `trip_assignments` carries no shop_id of its own; proving the trip
    // itself belongs to shopId (not just the assigned person) is what closes
    // the cross-tenant read this table's shape allows (CR-007 review
    // finding — mirrors getTripCrewIds's already-fixed join, src/db/trips/trips.ts).
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    // LEFT, not INNER, and the staff-role filter moved into the join: somebody
    // whose roles were stripped after they sailed has no `person_roles` row
    // left at all, so an inner join dropped them from a trip carrying their
    // recorded result. `isOnTripCrew` is what decides membership now.
    .leftJoin(
      personRoles,
      and(
        eq(personRoles.personId, peopleWithRemoved.id),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    )
    .where(
      and(
        eq(tripAssignments.tripId, tripId),
        eq(trips.shopId, shopId),
        eq(peopleWithRemoved.shopId, shopId),
        isOnTripCrew(db, shopId, tripId),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName));
  // The person id is carried through, not dropped. It used to be, which is what
  // made a per-person crew roll call unreachable: no surface downstream could
  // address a crew member even if the write path had allowed it (ADR
  // 20260804-crew-roll-call-is-per-person). It is now that roll call's subject
  // (ADR 20260803-per-person-crew-roll-call). Tenancy is proven by the joins
  // above, through `trips`, because `trip_assignments` has no `shop_id`.
  const byId = new Map<string, ManifestCrewMember & { shopRoles: string[] }>();
  for (const { person, tripRole, role } of rows) {
    const crew = byId.get(person.id) ?? {
      id: person.id,
      fullName: person.fullName,
      photoPath: person.staffPhotoPath,
      // Straight off the person record — crew are `people` rows, so the columns
      // a diver's contact lives in were already here and already populated for
      // anyone who has ever been a diver at this shop. Nothing was stored; it
      // was simply never read into the crew payload (dive-domain review
      // 20260810).
      emergencyContactName: person.emergencyContactName,
      emergencyContactPhone: person.emergencyContactPhone,
      roles: [],
      standingRatings: [],
      shopRoles: [],
    };
    // Null for a former staff member kept on the list by their roll-call
    // history: they hold no shop role any more, so `effectiveCrewRoles` falls
    // back to whatever job the roster recorded for them on this trip.
    if (role) crew.shopRoles.push(role);
    // The job on *this* boat when the roster says so, otherwise the standing
    // roles — one definition, src/lib/crew-and-boats/crew-roles.ts.
    crew.roles = effectiveCrewRoles({ tripRole, shopRoles: crew.shopRoles });
    // And the rating the job does not already say, beside it rather than
    // instead of it: the log and the incident export are asked what rating
    // each professional held.
    crew.standingRatings = standingRatingsBesideJob({ tripRole, shopRoles: crew.shopRoles });
    byId.set(person.id, crew);
  }
  return [...byId.values()].map(({ shopRoles: _shopRoles, ...crew }) => crew);
}
