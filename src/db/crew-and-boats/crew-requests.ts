import { and, asc, eq, gte, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { ratingCredentialsByPerson } from "@/db/accounts/staff-credentials";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  bookings,
  courses,
  crewAssignmentRequests,
  crewAvailabilityBlocks,
  includingRemoved,
  people,
  peopleWithRemoved,
  personRoles,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { courseCrewCountsByTrip } from "@/db/training/course-crew-counts";
import { bookedDiversCount, seatNotCancelled } from "@/db/trips/trips-queries";
import { CREWING_ROLES, can, type Role, STAFF_ROLES } from "@/lib/accounts/authz";
import {
  type AvailabilityBlock,
  type AwayNoteReader,
  awayNoteFor,
  type CrewAssignmentRequest,
} from "@/lib/crew-and-boats/crew-requests";
import {
  inWaterCrewRole,
  lapsedRungs,
  lastDayOfDeparture,
  unverifiedRungs,
} from "@/lib/crew-and-boats/crew-roles";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { courseCrewGap, courseSession } from "@/lib/training/course-ratios";
import { recordCrewNotices } from "./crew-notices";

/**
 * **The crew's own writes on the staffing week**.
 *
 * Staffing shipped as the owner's shift roster (ADR
 * 20260806-staffing-is-the-shift-roster) and every write on it was the owner's.
 * This is the second actor. Everything here holds to one rule, stated in
 * `src/lib/crew-and-boats/crew-requests.ts` and enforced here: **a crew member writes only
 * their own rows**, and an approved request goes onto a boat through the
 * ordinary `changeTripCrew` mutation rather than around it — so the agency
 * training ratio, the course rules and the roll-call guard all still apply.
 *
 * There is no second path onto a departure. A request is a request.
 */

/** Why a write was refused. Codes, never sentences — the surface picks the words. */
export type CrewWriteRefusal =
  /** Not this shop's live staff, or not the person whose row this is. */
  "not_allowed" | "person_not_found" | "trip_not_found" | "request_not_found" | "invalid_range";

export type CrewWriteOutcome = { ok: true; id: string } | { ok: false; reason: CrewWriteRefusal };

/**
 * Whether `actorPersonId` may write rows belonging to `subjectPersonId`.
 *
 * Two answers, and only two: **yourself**, always, provided you are this shop's
 * live staff; and **anyone**, if you can manage the roster. Everything else is
 * refused. The check is a live database read rather than a session claim, the
 * same discipline `activeStaffAttestorId` applies to a paper waiver — a person
 * removed from the shop this morning must not be able to book themselves onto
 * Saturday's boat this afternoon.
 */
async function mayWriteFor(
  tx: DbExecutor,
  shopId: string,
  actorPersonId: string,
  subjectPersonId: string,
  canManageRoster: boolean,
  allowed: readonly Role[] = STAFF_ROLES,
): Promise<boolean> {
  // Every role, not the first one the join happens to return: a divemaster who
  // also holds `diver` must not be refused because the rows came back in the
  // other order.
  const roles = await tx
    .select({ role: personRoles.role })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(and(eq(people.id, actorPersonId), eq(people.shopId, shopId)));
  if (!roles.some((row) => allowed.includes(row.role))) {
    return false;
  }
  return canManageRoster || actorPersonId === subjectPersonId;
}

/** Every live blackout that touches `[from, to]`, for the whole shop. */
export async function listCrewAvailabilityBlocks(
  db: DbExecutor,
  shopId: string,
  range: { from: string; to: string },
  /** Who is reading: the note leaves only for the person and owners and managers. */
  reader: AwayNoteReader,
  /** A declined row counts as nothing, except on the Shifts tab of the person it was declined for. */
  options: { includeDeclinedOf?: string } = {},
): Promise<(AvailabilityBlock & { createdAt: Date })[]> {
  const rows = await db
    .select()
    .from(crewAvailabilityBlocks)
    .where(
      and(
        eq(crewAvailabilityBlocks.shopId, shopId),
        isNull(crewAvailabilityBlocks.deletedAt),
        options.includeDeclinedOf
          ? or(
              ne(crewAvailabilityBlocks.status, "declined"),
              eq(crewAvailabilityBlocks.personId, options.includeDeclinedOf),
            )
          : ne(crewAvailabilityBlocks.status, "declined"),
        // Two inclusive ranges overlap unless one ends before the other starts.
        lte(crewAvailabilityBlocks.startsOn, range.to),
        gte(crewAvailabilityBlocks.endsOn, range.from),
      ),
    )
    .orderBy(asc(crewAvailabilityBlocks.startsOn));
  return rows.map((row) => ({
    id: row.id,
    personId: row.personId,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    note: awayNoteFor(row, reader),
    status: row.status,
    decisionNote: awayNoteFor({ personId: row.personId, note: row.decisionNote }, reader),
    // When the shop was told: a "working it anyway" said before it does not
    // cover it (`crewAwayByTrip`).
    createdAt: row.createdAt,
  }));
}

/**
 * The staffing week's days away for `personId`, each note only as they may
 * read it (`can(…, "readCrewAwayNote")`), and whether they manage staff
 * accounts, which the page's add-shift form asks too. One live role read,
 * then the blocks.
 */
export async function readStaffingWeekAway(
  db: AppDb,
  shopId: string,
  range: { from: string; to: string },
  personId: string,
): Promise<{ blocks: AvailabilityBlock[]; canManageStaffAccounts: boolean }> {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  const blocks = await listCrewAvailabilityBlocks(
    db,
    shopId,
    range,
    { personId, canReadCrewAwayNote: roles !== null && can(roles, "readCrewAwayNote") },
    { includeDeclinedOf: personId },
  );
  return { blocks, canManageStaffAccounts: roles !== null && can(roles, "manageStaffAccounts") };
}

/** A crew member says they are away for a range of days. */
export async function recordCrewAvailabilityBlock(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    actorPersonId: string;
    canManageRoster: boolean;
    startsOn: string;
    endsOn: string;
    note?: string | null;
    /**
     * The shop asks an owner to approve days off (`shops.time_off_approval_enabled`). Only a crew
     * member's own, written by themselves, is held: whoever can manage the roster writes
     * approved days, for themselves or anyone.
     */
    approvalRequired?: boolean;
  },
): Promise<CrewWriteOutcome> {
  if (input.endsOn < input.startsOn) return { ok: false, reason: "invalid_range" };
  return db.transaction(async (tx): Promise<CrewWriteOutcome> => {
    if (
      !(await mayWriteFor(
        tx,
        input.shopId,
        input.actorPersonId,
        input.personId,
        input.canManageRoster,
      ))
    ) {
      return { ok: false, reason: "not_allowed" };
    }
    // The subject must be this shop's own live person too — a valid actor with
    // roster rights must not be able to write a row against a stranger's id.
    const [subject] = await tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
      .limit(1);
    if (!subject) return { ok: false, reason: "person_not_found" };

    const [row] = await tx
      .insert(crewAvailabilityBlocks)
      .values({
        shopId: input.shopId,
        personId: input.personId,
        startsOn: input.startsOn,
        endsOn: input.endsOn,
        note: input.note?.trim() || null,
        status: input.approvalRequired && !input.canManageRoster ? "pending" : "approved",
        createdByPersonId: input.actorPersonId,
      })
      .returning({ id: crewAvailabilityBlocks.id });
    if (!row) throw new Error("recordCrewAvailabilityBlock: insert returned no row");
    return { ok: true, id: row.id };
  });
}

/** Days off waiting on an owner, soonest first, with who asked (the approval box). */
export async function listPendingTimeOff(
  db: DbExecutor,
  shopId: string,
  /** Shop-local today: days already over are not worth an answer. */
  fromDay: string,
): Promise<
  {
    id: string;
    personId: string;
    personName: string;
    startsOn: string;
    endsOn: string;
    note: string | null;
  }[]
> {
  return db
    .select({
      id: crewAvailabilityBlocks.id,
      personId: crewAvailabilityBlocks.personId,
      personName: peopleWithRemoved.fullName,
      startsOn: crewAvailabilityBlocks.startsOn,
      endsOn: crewAvailabilityBlocks.endsOn,
      note: crewAvailabilityBlocks.note,
    })
    .from(crewAvailabilityBlocks)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, crewAvailabilityBlocks.personId),
    )
    .where(
      and(
        eq(crewAvailabilityBlocks.shopId, shopId),
        eq(crewAvailabilityBlocks.status, "pending"),
        isNull(crewAvailabilityBlocks.deletedAt),
        gte(crewAvailabilityBlocks.endsOn, fromDay),
      ),
    )
    .orderBy(asc(crewAvailabilityBlocks.startsOn));
}

/**
 * An owner or manager answers a crew member's days off. Anyone else is refused, and so is a
 * request already answered, so a second tab cannot flip a decision silently.
 */
export async function decideCrewAvailabilityBlock(
  db: AppDb,
  input: {
    shopId: string;
    blockId: string;
    decision: "approved" | "declined";
    reason?: string | null;
    decidedByPersonId: string;
    canManageRoster: boolean;
    now?: Date;
  },
): Promise<CrewWriteOutcome> {
  if (!input.canManageRoster) return { ok: false, reason: "not_allowed" };
  const now = input.now ?? nowDate();
  const [row] = await db
    .update(crewAvailabilityBlocks)
    .set({
      status: input.decision,
      decidedByPersonId: input.decidedByPersonId,
      decidedAt: now,
      decisionNote: input.reason?.trim() || null,
    })
    .where(
      and(
        eq(crewAvailabilityBlocks.id, input.blockId),
        eq(crewAvailabilityBlocks.shopId, input.shopId),
        eq(crewAvailabilityBlocks.status, "pending"),
        isNull(crewAvailabilityBlocks.deletedAt),
      ),
    )
    .returning({ id: crewAvailabilityBlocks.id });
  return row ? { ok: true, id: row.id } : { ok: false, reason: "request_not_found" };
}

/** Soft, like every delete (ADR 20260820-every-delete-is-soft). */
export async function deleteCrewAvailabilityBlock(
  db: AppDb,
  input: {
    shopId: string;
    blockId: string;
    actorPersonId: string;
    canManageRoster: boolean;
    now?: Date;
  },
): Promise<CrewWriteOutcome> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx): Promise<CrewWriteOutcome> => {
    const [block] = await tx
      .select({ id: crewAvailabilityBlocks.id, personId: crewAvailabilityBlocks.personId })
      .from(crewAvailabilityBlocks)
      .where(
        and(
          eq(crewAvailabilityBlocks.id, input.blockId),
          eq(crewAvailabilityBlocks.shopId, input.shopId),
          isNull(crewAvailabilityBlocks.deletedAt),
        ),
      )
      .limit(1);
    if (!block) return { ok: false, reason: "request_not_found" };
    if (
      !(await mayWriteFor(
        tx,
        input.shopId,
        input.actorPersonId,
        block.personId,
        input.canManageRoster,
      ))
    ) {
      return { ok: false, reason: "not_allowed" };
    }
    await tx
      .update(crewAvailabilityBlocks)
      .set({ deletedAt: now })
      .where(eq(crewAvailabilityBlocks.id, block.id));
    return { ok: true, id: block.id };
  });
}

/** Live requests against a set of departures, newest ask first within a trip. */
export async function listCrewAssignmentRequests(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<CrewAssignmentRequest[]> {
  if (tripIds.length === 0) return [];
  const rows = await db
    .select({ request: crewAssignmentRequests, person: peopleWithRemoved })
    .from(crewAssignmentRequests)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, crewAssignmentRequests.personId),
    )
    .where(and(eq(crewAssignmentRequests.shopId, shopId), isNull(crewAssignmentRequests.deletedAt)))
    .orderBy(
      asc(crewAssignmentRequests.requestedAt),
      asc(peopleWithRemoved.fullName),
      asc(crewAssignmentRequests.id),
    );
  const wanted = new Set(tripIds);
  const live = rows.filter((row) => wanted.has(row.request.tripId));
  // What each requester would be worth in the water, for the person answering
  //. A second query rather than a join on the select above: one
  // row per `(person, role)` would fan the requests out and silently duplicate
  // every ask made by somebody holding two roles.
  const requesterIds = live.map((row) => row.request.personId);
  const rolesByPerson = await shopRolesByPerson(db, requesterIds);
  // The hint states the supervision claim ("this ask will not close the
  // gap"), so it reads the requester's recorded ratings against the
  // departure's last shop-local day, as Today, the staffing week and the trip
  // page do. Otherwise a lapsed instructor's ask
  // was hinted as closing a gap the Today row on the same session says it
  // will not. The crew editor's refusals still count the roster's claim
  // (H-20260825-staff-credentials-renewal-clock), so approving the ask is never refused for a lapse.
  const credentials = await ratingCredentialsByPerson(db, shopId, requesterIds);
  const divesOnByTrip = await lastDayByTrip(db, shopId, [
    ...new Set(live.map((row) => row.request.tripId)),
  ]);
  return live.map(({ request, person }) => {
    const divesOn = divesOnByTrip.get(request.tripId);
    return {
      id: request.id,
      tripId: request.tripId,
      personId: request.personId,
      personName: person.fullName,
      // No per-trip role: the ask names a departure, never a job on it, so this
      // is the shop-wide inference `inWaterCrewRole` makes for an unspecified
      // row, narrowed by any rung the requester's ratings have lapsed off by
      // the day the departure is last in the water.
      inWaterRole: inWaterCrewRole({
        tripRole: null,
        shopRoles: rolesByPerson.get(request.personId) ?? [],
        lapsedRungs:
          divesOn === undefined
            ? []
            : lapsedRungs(credentials.get(request.personId) ?? [], divesOn.last, divesOn.first),
        unverifiedRungs:
          divesOn === undefined
            ? []
            : unverifiedRungs(credentials.get(request.personId) ?? [], divesOn.first),
      }),
      state: request.decision ?? "pending",
      requestedAt: request.requestedAt,
    };
  });
}

/**
 * The shop-local day each of these live departures is last in the water on
 * (`lastDayOfDeparture`), the day a requester's ratings are read against.
 */
async function lastDayByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, { first: CalendarDate; last: CalendarDate }>> {
  const byTrip = new Map<string, { first: CalendarDate; last: CalendarDate }>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      id: trips.id,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      timeZone: shops.timezone,
    })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(and(eq(trips.shopId, shopId), inArray(trips.id, [...tripIds])));
  for (const row of rows)
    byTrip.set(row.id, {
      first: calendarDateInTimezone(row.startsAt, row.timeZone),
      last: lastDayOfDeparture(row.endsAt, row.timeZone),
    });
  return byTrip;
}

/** Every standing role each of these people holds, folded one entry per person. */
async function shopRolesByPerson(
  db: DbExecutor,
  personIds: readonly string[],
): Promise<Map<string, string[]>> {
  const byPerson = new Map<string, string[]>();
  const wanted = [...new Set(personIds)];
  if (wanted.length === 0) return byPerson;
  const rows = await db
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .where(inArray(personRoles.personId, wanted));
  for (const row of rows) {
    byPerson.set(row.personId, [...(byPerson.get(row.personId) ?? []), row.role]);
  }
  return byPerson;
}

/**
 * Whether this departure is **still over a ratio only an instructor closes**
 * right now — asked after an approval has already run through
 * `changeTripCrew`, so the answer describes the boat as it stands rather than
 * predicting it.
 *
 * `INTRO_COURSE_RATIO` credits an assistant zero
 * students, so approving a divemaster onto an over-ratio DSD session moves
 * capacity by nothing and the plain "Approved, and they're on the crew" reads
 * as a gap closed. The entry-level cap past its per-instructor ceiling is the
 * same case: no number of assistants buys a
 * seat there either, so the gap's own `remedy` answers, not its ratio kind. Measured rather than inferred from the requester's roles,
 * because the honest sentence is about the session, and a second instructor
 * approved in the same minute must not leave this saying the wrong thing.
 *
 * Composed from `courseCrewGap` (src/lib/training/course-ratios.ts) and Today's own crew
 * counter — never a second ratio detector.
 */
export async function tripRatioGapNeedsInstructor(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<boolean> {
  const [row] = await db
    // The students, its divers: a priced rider is a passenger.
    .select({ course: courses, diveMode: tripsWithDeleted.diveMode, booked: bookedDiversCount() })
    .from(tripsWithDeleted)
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .leftJoin(bookings, and(eq(bookings.tripId, tripsWithDeleted.id), seatNotCancelled))
    .where(
      and(
        and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id, courses.id)
    .limit(1);
  if (!row?.course) return false;
  const counts = (await courseCrewCountsByTrip(db, shopId, [tripId])).get(tripId) ?? {
    instructorCount: 0,
    assistantCount: 0,
  };
  const gap = courseCrewGap({
    course: courseSession(row.course, row.diveMode),
    instructorCount: counts.instructorCount,
    assistantCount: counts.assistantCount,
    booked: row.booked,
  });
  return gap.code === "over_ratio" && gap.remedy === "instructor";
}

/**
 * A crew member asks to work one departure.
 *
 * The blackout check lives in `src/lib/crew-and-boats/crew-requests.ts` and runs at the
 * surface, so the affordance and the write agree; this refuses the shapes only
 * the database can see — a departure that is not this shop's or not live, and a
 * second ask, which the partial unique index makes a race-safe fact rather than
 * a pre-check.
 */
export async function requestCrewAssignment(
  db: AppDb,
  input: { shopId: string; tripId: string; personId: string; actorPersonId: string; now?: Date },
): Promise<CrewWriteOutcome> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx): Promise<CrewWriteOutcome> => {
    // Nobody asks on somebody else's behalf: a request is a statement about
    // what *you* want to work, so `canManageRoster` buys nothing here.
    if (
      !(await mayWriteFor(
        tx,
        input.shopId,
        input.actorPersonId,
        input.personId,
        false,
        CREWING_ROLES,
      ))
    ) {
      return { ok: false, reason: "not_allowed" };
    }
    const [trip] = await tx
      .select({ id: trips.id })
      .from(trips)
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
      .limit(1);
    if (!trip) return { ok: false, reason: "trip_not_found" };

    const [existing] = await tx
      .select({ id: crewAssignmentRequests.id })
      .from(crewAssignmentRequests)
      .where(
        and(
          eq(crewAssignmentRequests.tripId, input.tripId),
          eq(crewAssignmentRequests.personId, input.personId),
          isNull(crewAssignmentRequests.deletedAt),
        ),
      )
      .limit(1);
    // A second tap is the same ask, not a second one.
    if (existing) return { ok: true, id: existing.id };

    const [row] = await tx
      .insert(crewAssignmentRequests)
      .values({
        shopId: input.shopId,
        tripId: input.tripId,
        personId: input.personId,
        requestedAt: now,
      })
      .returning({ id: crewAssignmentRequests.id });
    if (!row) throw new Error("requestCrewAssignment: insert returned no row");
    return { ok: true, id: row.id };
  });
}

/**
 * The owner answers a request.
 *
 * **Approving does not assign anybody here.** It stamps the decision and hands
 * `answerCrewRequest` the trip and person to run through `applyTripCrewChange`, which is
 * where the ratio, the course rules and the roll-call guard live. Splitting it
 * that way is the whole point of the model: if this wrote a `trip_assignments`
 * row directly it would be a second, weaker path onto a boat.
 */
export async function decideCrewAssignmentRequest(
  db: DbExecutor,
  input: {
    shopId: string;
    requestId: string;
    decision: "approved" | "declined";
    decidedByPersonId: string;
    /**
     * Whether this person may manage the roster (`canPerson(…, "manageStaffAccounts")`).
     * Passed rather than re-derived, so the surface's gate and this one are the
     * same fact — and required, because a crew member approving their own ask
     * is exactly the shape this table exists to prevent.
     */
    canManageRoster: boolean;
    now?: Date;
  },
): Promise<
  | { ok: true; id: string; tripId: string; personId: string }
  | { ok: false; reason: CrewWriteRefusal }
> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    // Only somebody who can manage the roster answers a request — never the
    // person who made it, which `mayWriteFor`'s "yourself, always" branch would
    // otherwise allow. Both halves are checked: the caller's gate, and this
    // shop's own live-staff read.
    if (!input.canManageRoster) return { ok: false as const, reason: "not_allowed" as const };
    if (
      !(await mayWriteFor(tx, input.shopId, input.decidedByPersonId, input.decidedByPersonId, true))
    ) {
      return { ok: false as const, reason: "not_allowed" as const };
    }

    const [request] = await tx
      .select()
      .from(crewAssignmentRequests)
      .where(
        and(
          eq(crewAssignmentRequests.id, input.requestId),
          eq(crewAssignmentRequests.shopId, input.shopId),
          isNull(crewAssignmentRequests.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!request) return { ok: false as const, reason: "request_not_found" as const };
    // Already answered: the answer stands, so another desk's old page can't turn a decline into
    // an approval, nor report one that was never given.
    if (request.decision) {
      if (request.decision !== input.decision) {
        return { ok: false as const, reason: "request_not_found" as const };
      }
      return {
        ok: true as const,
        id: request.id,
        tripId: request.tripId,
        personId: request.personId,
      };
    }

    await tx
      .update(crewAssignmentRequests)
      .set({
        decision: input.decision,
        decidedAt: now,
        decidedByPersonId: input.decidedByPersonId,
      })
      .where(eq(crewAssignmentRequests.id, request.id));
    // The asker hears the answer (ADR 20261009-crew-hear-about-their-boats).
    // An approval's own assignment, made next by the caller, nets into it.
    await recordCrewNotices(
      tx,
      [
        {
          shopId: input.shopId,
          tripId: request.tripId,
          personId: request.personId,
          change: input.decision === "approved" ? "request_approved" : "request_declined",
          actorPersonId: input.decidedByPersonId,
        },
      ],
      now,
    );
    return {
      ok: true as const,
      id: request.id,
      tripId: request.tripId,
      personId: request.personId,
    };
  });
}
