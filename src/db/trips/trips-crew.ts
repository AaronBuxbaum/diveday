import { and, asc, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { clearCrewAwayAcknowledgements } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { flushUrgentCrewNotices, recordCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { crewHaveScheduledShifts } from "@/db/crew-and-boats/crew-shift-scheduling";
import { getShopPersonName } from "@/db/people/people";
import { recordTripActivity } from "@/db/platform/operations";
import {
  includingDeleted,
  people,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  tripScheduleDays,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { invalidateTrainingPlansForCrewChange } from "@/db/training/training-plan-crew";
import { CREWING_ROLES, STAFF_ROLES } from "@/lib/accounts/authz";
import { reviewManifestChange } from "@/lib/boarding/manifest-change-review";
import { countInWaterCrew, type TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { legWindow, windowsOverlap } from "./trips-clashes";
import { crewBusyElsewhere } from "./trips-crew-clashes";
import {
  clearHelpRequestHelpers,
  crewsAnotherBoatThen,
  crewWithRollCallHistory,
  lockTripForCrewChange,
} from "./trips-crew-guards";
import { listCrewableStaff, type listStaff } from "./trips-crew-reads";

/** A bare id leaves the per-trip role alone; the object form sets it, and `null` clears it. */
export type TripCrewMemberInput = string | { personId: string; tripRole?: TripCrewRole | null };

function crewInputPersonId(entry: TripCrewMemberInput): string {
  return typeof entry === "string" ? entry : entry.personId;
}

function currentCrew(tx: AppTransaction, tripId: string) {
  return tx
    .select({
      personId: tripAssignments.personId,
      offlineIncarnation: tripAssignments.offlineIncarnation,
      tripRole: tripAssignments.tripRole,
      assignedByPersonId: tripAssignments.assignedByPersonId,
      coverAskedAt: tripAssignments.coverAskedAt,
      trainingPlanInstructorPersonId: tripAssignments.trainingPlanInstructorPersonId,
      trainingPlanByPersonId: tripAssignments.trainingPlanByPersonId,
      trainingPlanAt: tripAssignments.trainingPlanAt,
    })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, tripId));
}

type CurrentCrewRow = Awaited<ReturnType<typeof currentCrew>>[number];

function rewrittenCourseCrewIsSafe(
  requested: readonly TripCrewMemberInput[],
  staff: Awaited<ReturnType<typeof listStaff>>,
  roleAfterChange: (entry: TripCrewMemberInput) => TripCrewRole | null,
): boolean {
  // Roles as this edit leaves them, via the one rule (`countInWaterCrew`, ADR 20260803-per-trip-crew-role), never `person_roles` alone.
  const proposedCrew = requested.map((entry) => ({
    tripRole: roleAfterChange(entry),
    shopRoles: staff.find((member) => member.person.id === crewInputPersonId(entry))?.roles ?? [],
  }));
  const review = reviewManifestChange({
    courseRequiresInstructor: true,
    proposedCrew,
  });
  if (review.blocking) return false;
  // The roster's claim: no `lapsedRungs`, so a lapsed rating never refuses
  // an assignment (H-20260825-staff-credentials-renewal-clock).
  const { instructorCount } = countInWaterCrew(proposedCrew);
  // No ratio check: the manifest must say who is aboard, so an over-ratio crew is recorded and surfaced as `over_ratio`; new bookings are still refused at the tightened cap.
  return instructorCount > 0;
}

function rewrittenCrewRows(
  ids: { shopId: string; tripId: string; actorPersonId: string | null },
  requested: readonly TripCrewMemberInput[],
  existing: readonly CurrentCrewRow[],
  roleAfterChange: (entry: TripCrewMemberInput) => TripCrewRole | null,
  changedPeople: readonly string[],
) {
  return requested.map((entry) => {
    const personId = crewInputPersonId(entry);
    const tripRole = roleAfterChange(entry);
    const prior = existing.find((row) => row.personId === personId);
    // Who rostered someone whose place did not change stays who did; a
    // newcomer or a new role is this staffer's doing.
    const kept = prior !== undefined && prior.tripRole === tripRole;
    const preservePlan =
      kept && prior && !changedPeople.includes(prior.trainingPlanInstructorPersonId ?? "");
    return {
      shopId: ids.shopId,
      tripId: ids.tripId,
      personId,
      ...(prior
        ? {
            offlineIncarnation: prior.offlineIncarnation,
            coverAskedAt: prior.coverAskedAt,
          }
        : {}),
      tripRole,
      trainingPlanInstructorPersonId: preservePlan ? prior.trainingPlanInstructorPersonId : null,
      trainingPlanByPersonId: preservePlan ? prior.trainingPlanByPersonId : null,
      trainingPlanAt: preservePlan ? prior.trainingPlanAt : null,
      assignedByPersonId: kept ? prior.assignedByPersonId : ids.actorPersonId,
    };
  });
}

/**
 * Replace a trip's crew; only shop staff stick. Proves the trip is this shop's in the same transaction, since
 * `trip_assignments` has no `shop_id` (CR-007); false otherwise. Delete-all-then-insert, so per-trip roles are read
 * back and carried forward for anyone who stays (ADR 20260803-per-trip-crew-role).
 */
export async function setTripCrew(
  db: AppDb,
  shopId: string,
  tripId: string,
  personIds: readonly TripCrewMemberInput[],
  options: CrewChangeOptions & {
    stillWanted?: (tx: AppTransaction) => Promise<boolean>;
  } = {},
): Promise<boolean> {
  const staff = await listCrewableStaff(db, shopId);
  const requested = personIds.filter((entry) =>
    staff.some((s) => s.person.id === crewInputPersonId(entry)),
  );
  const valid = requested.map(crewInputPersonId);
  const changed = await db.transaction(async (tx) => {
    if (options.stillWanted && !(await options.stillWanted(tx))) return false;
    // Shared: erasure and merge still exclude this write, and a boarding
    // capture elsewhere in the shop no longer waits for it. Crew writers and
    // plan writes serialize on the crew schedule's own lock.
    await lockBoardingCertificationEvidence(tx, shopId, "boarding");
    await lockCrewSchedule(tx, shopId, "crew");
    const trip = await lockTripForCrewChange(tx, shopId, tripId);
    if (!trip) return false;
    // Read first: the course check needs each person's job, and the rewrite carries the roles forward.
    const existing = await currentCrew(tx, tripId);
    const existingRoles = new Map(existing.map((row) => [row.personId, row.tripRole] as const));
    const newlyAssigned = valid.filter((personId) => !existingRoles.has(personId));
    if (
      options.requireScheduledShift &&
      !(await crewHaveScheduledShifts(tx, shopId, trip, newlyAssigned))
    )
      return false;
    const roleAfterChange = (entry: TripCrewMemberInput) => {
      const personId = crewInputPersonId(entry);
      const specified = typeof entry === "string" ? undefined : entry.tripRole;
      // `undefined` means the caller did not mention the role; an explicit
      // `null` clears it.
      return specified === undefined ? (existingRoles.get(personId) ?? null) : specified;
    };
    const dropped = [...existingRoles.keys()].filter((personId) => !valid.includes(personId));
    if (
      dropped.length > 0 &&
      (await crewWithRollCallHistory(tx, shopId, tripId, dropped)).size > 0
    ) {
      return false;
    }
    if (trip.courseId && !rewrittenCourseCrewIsSafe(requested, staff, roleAfterChange))
      return false;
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
    // Whoever came off takes "working it anyway" with them.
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
      await tx
        .insert(tripAssignments)
        .values(
          rewrittenCrewRows(
            { shopId, tripId, actorPersonId: options.actorPersonId ?? null },
            requested,
            existing,
            roleAfterChange,
            changedPeople,
          ),
        );
    }
    return true;
  });
  // The crew is on the manifest (ADR 20260804-manifest-web-push): push outside the transaction, and only on a real change.
  if (changed) {
    await publishManifestEvent(db, shopId, tripId);
    // Late news goes now, not on the hour (`flushUrgentCrewNotices`).
    await flushUrgentCrewNotices(db, { shopId, tripIds: [tripId], now: options.now });
  }
  return changed;
}

/** Who is making the change, so the crew hear about it and that staffer does not (ADR 20261009-crew-hear-about-their-boats). */
export type CrewChangeOptions = {
  actorPersonId?: string | null;
  now?: Date;
  /** Advance scheduling, not operational evidence. */
  requireScheduledShift?: boolean;
};

export type TripCrewChange = {
  personId: string;
  operation: "assign" | "unassign";
  /** Per-trip job (ADR 20260803-per-trip-crew-role): omit to keep, `null` to clear; ignored on `unassign`. */
  tripRole?: TripCrewRole | null;
};

/**
 * Why a crew change was refused. `crew_clash` (already rostered on an overlapping departure) is the only one whose
 * fix is not "try again"; everything else is `refused`, since no other reason changes what a staffer does.
 */
type TripCrewRefusal = "crew_clash" | "refused";

/** What one crew change did, and — when it did nothing — why. */
export type TripCrewOutcome = { ok: true } | { ok: false; refusal: TripCrewRefusal };

async function mayChangePlace(
  tx: AppTransaction,
  shopId: string,
  tripId: string,
  change: TripCrewChange,
): Promise<boolean> {
  const [eligible] = await tx
    .select({ personId: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tripId))
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        eq(peopleWithRemoved.shopId, shopId),
        eq(peopleWithRemoved.id, change.personId),
        // A removed person cannot be put on a boat, but must still be
        // takeable off one they were already crewing.
        change.operation === "assign" ? isNull(peopleWithRemoved.deletedAt) : undefined,
        inArray(
          personRoles.role,
          change.operation === "assign" ? [...CREWING_ROLES] : [...STAFF_ROLES],
        ),
      ),
    )
    .limit(1);
  return eligible !== undefined;
}

/** Whether a course session's crew, as the change leaves it, still has an instructor in the water (`countInWaterCrew`); ratio is not asked. */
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
  // The roster's claim, as in `setTripCrew` (H-20260825-staff-credentials-renewal-clock).
  return countInWaterCrew(proposedCrew).instructorCount > 0;
}

async function courseSurvivesChange(
  tx: AppTransaction,
  tripId: string,
  change: TripCrewChange,
): Promise<boolean> {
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
  return courseCrewKeepsInstructor(tx, proposedRoles);
}

async function recordCrewLine(
  tx: AppTransaction,
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
  code: "crew_assigned" | "crew_removed",
  { actorPersonId }: CrewChangeOptions,
): Promise<void> {
  if (!actorPersonId) return;
  const crew = await getShopPersonName(tx, shopId, personId);
  if (crew === null) return;
  await recordTripActivity(tx, {
    shopId,
    tripId,
    actorPersonId,
    subjectPersonId: personId,
    entry: { code, crew },
  });
}

async function assignToCrew(
  tx: AppTransaction,
  shopId: string,
  tripId: string,
  change: TripCrewChange,
  options: CrewChangeOptions,
): Promise<TripCrewOutcome> {
  // **The one refusal that carries its own name.** Same predicate, same
  // vocabulary as the standing clash this panel now reports (`crewClashes`
  // above): one person, two hulls, these same hours.
  if (await crewsAnotherBoatThen(tx, { shopId, tripId, personId: change.personId })) {
    return { ok: false, refusal: "crew_clash" };
  }
  const [already] = await tx
    .select({ personId: tripAssignments.personId, tripRole: tripAssignments.tripRole })
    .from(tripAssignments)
    .where(and(eq(tripAssignments.tripId, tripId), eq(tripAssignments.personId, change.personId)))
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
    await recordCrewLine(
      tx,
      { shopId, tripId, personId: change.personId },
      "crew_assigned",
      options,
    );
  }
  const insert = tx.insert(tripAssignments).values({
    shopId,
    tripId,
    personId: change.personId,
    tripRole: change.tripRole ?? null,
    assignedByPersonId: options.actorPersonId ?? null,
  });
  // A role change on an existing assignment arrives via the conflict path; `onConflictDoNothing` would keep the old role. Only a named role is written.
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
  return { ok: true };
}

async function unassignFromCrew(
  tx: AppTransaction,
  shopId: string,
  tripId: string,
  change: TripCrewChange,
  options: CrewChangeOptions,
): Promise<TripCrewOutcome> {
  // Clear the promise before deleting the crew row. Help-request assignment
  // locks the request before sharing the crew row, so this keeps one lock
  // order and avoids a crew-change/assignment deadlock.
  await invalidateTrainingPlansForCrewChange(tx, shopId, tripId, [change.personId]);
  await clearHelpRequestHelpers(tx, shopId, tripId, [change.personId], options.now);
  const removed = await tx
    .delete(tripAssignments)
    .where(and(eq(tripAssignments.tripId, tripId), eq(tripAssignments.personId, change.personId)))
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
    await recordCrewLine(
      tx,
      { shopId, tripId, personId: change.personId },
      "crew_removed",
      options,
    );
  }
  return { ok: true };
}

export async function applyTripCrewChange(
  tx: AppTransaction,
  shopId: string,
  tripId: string,
  change: TripCrewChange,
  options: CrewChangeOptions = {},
): Promise<TripCrewOutcome> {
  // Shared, then the crew schedule's own lock, as in `setTripCrew` above.
  await lockBoardingCertificationEvidence(tx, shopId, "boarding");
  await lockCrewSchedule(tx, shopId, "crew");
  if (!(await mayChangePlace(tx, shopId, tripId, change))) return { ok: false, refusal: "refused" };

  const targetTrip = await lockTripForCrewChange(tx, shopId, tripId);
  if (!targetTrip) return { ok: false, refusal: "refused" };
  if (
    options.requireScheduledShift &&
    change.operation === "assign" &&
    !(await crewHaveScheduledShifts(tx, shopId, targetTrip, [change.personId]))
  )
    return { ok: false, refusal: "refused" };
  // Nobody with per-person roll-call history on this trip is removable — the
  // same guard `setTripCrew` applies, checked before the course rules so the
  // refusal reason cannot depend on whether the trip happens to be a course.
  if (
    change.operation === "unassign" &&
    (await crewWithRollCallHistory(tx, shopId, tripId, [change.personId])).size > 0
  ) {
    return { ok: false, refusal: "refused" };
  }

  // No ratio check, as in `setTripCrew`: removing someone not on the boat must always be recordable.
  if (targetTrip.courseId && !(await courseSurvivesChange(tx, tripId, change))) {
    return { ok: false, refusal: "refused" };
  }

  return change.operation === "assign"
    ? assignToCrew(tx, shopId, tripId, change, options)
    : unassignFromCrew(tx, shopId, tripId, change, options);
}

export async function changeTripCrewOutcome(
  db: AppDb,
  shopId: string,
  tripId: string,
  change: TripCrewChange,
  options: CrewChangeOptions = {},
): Promise<TripCrewOutcome> {
  const outcome = await db.transaction((tx) =>
    applyTripCrewChange(tx, shopId, tripId, change, options),
  );
  // Late news goes now, not on the hour (`flushUrgentCrewNotices`).
  if (outcome.ok) await flushUrgentCrewNotices(db, { shopId, tripIds: [tripId], now: options.now });
  return outcome;
}

/** The boolean view of {@link changeTripCrewOutcome}, which owns every guard; the Crew panel takes the outcome for its wording. */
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
type CrewMoveRefusal =
  | TripCrewRefusal
  | "not_on_crew"
  | "same_departure"
  /** Either boat has left: who crewed it is a record by then, not a plan. */
  | "departed";

export type CrewMoveOutcome = { ok: true } | { ok: false; refusal: CrewMoveRefusal };

/** Move a crew member between departures in one step, keeping their job, or neither (`docs/engineering/code-notes/db-trips-trips-crew.md`). */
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
          id: tripsWithDeleted.id,
          startsAt: tripsWithDeleted.startsAt,
          endsAt: tripsWithDeleted.endsAt,
          courseId: tripsWithDeleted.courseId,
          status: tripsWithDeleted.status,
        })
        .from(tripsWithDeleted)
        .where(
          and(
            eq(tripsWithDeleted.id, id),
            eq(tripsWithDeleted.shopId, shopId),
            isNull(tripsWithDeleted.deletedAt),
          ),
        )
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
          inArray(personRoles.role, [...CREWING_ROLES]),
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
      shopId,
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
    await recordCrewLine(tx, { shopId, tripId: from.id, personId }, "crew_removed", options);
    await recordCrewLine(tx, { shopId, tripId: to.id, personId }, "crew_assigned", options);
    return { ok: true };
  });
  if (outcome.ok) {
    await publishManifestEvent(db, shopId, fromTripId);
    await publishManifestEvent(db, shopId, toTripId);
    await flushUrgentCrewNotices(db, { shopId, tripIds: [fromTripId, toTripId], now: options.now });
  }
  return outcome;
}

/** A departure a crew member here could be moved to, as the crew panel lists it. */
export type CrewMoveTarget = { id: string; title: string; startsAt: Date };

/** This shop's other live, unsailed departures in the window (shop-local day); `moveTripCrewMember` remains the gate. */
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
