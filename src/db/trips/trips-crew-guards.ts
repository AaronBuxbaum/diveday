import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { markCrewPersonId } from "@/db/boarding/roll-call-subject";
import type { AppTransaction, DbExecutor } from "@/db/client";
import {
  crewMarks,
  personRoles,
  tripAssignments,
  tripHelpRequests,
  tripScheduleDays,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { reviewManifestChange } from "@/lib/boarding/manifest-change-review";
import { countInWaterCrew, type TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { nowDate } from "@/lib/time/clock";
import { legWindow, windowsOverlap } from "./trips-clashes";

/**
 * Who already has a per-person crew roll-call result on this trip (ADR 20260803-per-person-crew-roll-call). Taking
 * them off the crew would hide that safety history and could flip an open checkpoint to complete. `cleared` rows
 * count: a clear undoes a result, not membership of the count.
 */
export async function crewWithRollCallHistory(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  personIds: readonly string[],
): Promise<Set<string>> {
  if (personIds.length === 0) return new Set();
  const rows = await tx
    .selectDistinct({ personId: markCrewPersonId(crewMarks) })
    .from(crewMarks)
    .where(
      and(
        eq(crewMarks.shopId, shopId),
        eq(crewMarks.tripId, tripId),
        inArray(crewMarks.crewPersonId, [...personIds]),
      ),
    );
  return new Set(rows.map((row) => row.personId));
}

/** The departure whose crew is changing, locked; null when it is not this shop's or is deleted. */
export async function lockTripForCrewChange(tx: AppTransaction, shopId: string, tripId: string) {
  const [trip] = await tx
    .select({
      id: tripsWithDeleted.id,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      courseId: tripsWithDeleted.courseId,
    })
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("update");
  return trip ?? null;
}

/** Whether a course session's crew, as the change leaves it, still has an instructor in the water (`countInWaterCrew`); ratio is not asked. */
export async function courseCrewKeepsInstructor(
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
  // The roster's claim, as in `setTripCrew` (H-20260825-staff-credentials-renewal-clock).
  return countInWaterCrew(proposedCrew).instructorCount > 0;
}

/** Whether this person already crews another departure in this one's hours. */
export async function crewsAnotherBoatThen(
  tx: AppTransaction,
  shopId: string,
  tripId: string,
  personId: string,
): Promise<boolean> {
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
          .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
          .limit(1);
  const conflict = await tx
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripAssignments.tripId))
    .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, tripsWithDeleted.id))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.shopId, shopId),
        ne(tripsWithDeleted.id, tripId),
        eq(tripAssignments.personId, personId),
        // The one overlap predicate every clash reader shares
        // (src/db/trips/trips-clashes.ts), so a refusal here and a warning there
        // cannot disagree about the same pair of departures.
        or(
          ...effectiveDays.map((day) =>
            windowsOverlap(legWindow(tripScheduleDays, tripsWithDeleted), day),
          ),
        ),
      ),
    )
    .limit(1);
  return conflict.length > 0;
}

/** A removed crew member is no longer the promised helper: an acknowledged request goes back to the desk; a handled one keeps its helper. */
export async function clearHelpRequestHelpers(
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
