// file-length-ok: over the limit when the rule was set
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { requireActiveStaffId } from "@/db/accounts/authz";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import { verifiedLevelCardsOfSeat } from "@/db/certifications/card-columns";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { survivingPersonNames } from "@/db/people/people";
import { isLockWaitRefusal } from "@/db/platform/lock-bounds";
import { queryAll, unshownOrder, violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  bookings,
  buddyTeamEvents,
  buddyTeamMembers,
  cards,
  courses,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripAssignments,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  type PartyDeparture,
  type PartyLeftReason,
  type PartyMember,
  partyAgesUnconfirmed,
  partyLeftReason,
} from "@/lib/boarding/party-teams";
import { seatName } from "@/lib/bookings/held-seat";
import { isDiver } from "@/lib/bookings/participant-types";
import { ageOnDate } from "@/lib/people/age";
import { mustExist } from "@/lib/platform/must-exist";
import { isUuid } from "@/lib/platform/uuid";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { publishManifestEvent } from "./manifest-events";

/**
 * Buddy teams on a departure (ADR 20260804-buddy-teams): two or more members, each a seated diver or crew.
 * The unique index on `booking_id` keeps a diver in at most one team under concurrency; crew may lead several.
 * Changes are explicit acts, and every act appends to `buddy_team_events`, which outlives a dissolve.
 */

/** A member as a caller names one: a seated diver, or a crew person. */
export type BuddyTeamMemberInput =
  | { kind: "diver"; bookingId: string }
  | { kind: "crew"; personId: string };

/** Every way a team write can be refused. Codes, never sentences. */
export type BuddyTeamRefusal =
  | "staff_not_found"
  | "trip_unavailable"
  | "booking_unavailable"
  | "crew_unavailable"
  | "duplicate_member"
  | "too_few_members"
  | "already_teamed"
  | "team_not_found"
  | "not_a_member"
  | "busy"
  /** A snorkeler's or rider's seat (ADR 20261007-participant-types): not going under, not a teammate. */
  | "not_a_diver";

export type FormBuddyTeamOutcome =
  | { ok: true; teamId: string }
  | { ok: false; reason: BuddyTeamRefusal };

export type BuddyTeamMutationOutcome = { ok: true } | { ok: false; reason: BuddyTeamRefusal };

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

/** A member resolved against the roster, with the name the trail records. */
type ResolvedMember = BuddyTeamMemberInput & { fullName: string };

const MIN_BUDDY_TEAM_SIZE = 2;

/** Stable display order inside a team, and the order the trail records names in. */
function sortMembers<T extends { fullName: string }>(members: T[], key: (m: T) => string): T[] {
  return [...members].sort((a, b) =>
    a.fullName === b.fullName ? key(a).localeCompare(key(b)) : a.fullName.localeCompare(b.fullName),
  );
}

/** Lower-cased: Postgres compares uuids canonically, so mixed case would slip past the duplicate check. */
function memberKey(member: BuddyTeamMemberInput): string {
  return member.kind === "diver"
    ? `booking:${member.bookingId.toLowerCase()}`
    : `crew:${member.personId.toLowerCase()}`;
}

/** Same tenancy and trip-status gate `recordRollCall` applies. */
async function requireScheduledTrip(tx: Tx, shopId: string, tripId: string): Promise<boolean> {
  // Locked like every seat write, so a team forming and a seat leaving the water serialize (ADR 20261007-participant-types).
  const [trip] = await tx
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("update");
  return Boolean(trip);
}

/** Lock even a cancelled or deleted departure before changing an existing team. */
async function lockTeamTrip(tx: Tx, shopId: string, tripId: string): Promise<boolean> {
  const [trip] = await tx
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
    .for("update");
  return Boolean(trip);
}

/** Hold every named person before reading names for a team event. */
async function lockTeamPeople(
  tx: Tx,
  shopId: string,
  tripId: string,
  members: readonly BuddyTeamMemberInput[],
) {
  const bookingIds = members.flatMap((member) =>
    member.kind === "diver" && isUuid(member.bookingId) ? [member.bookingId] : [],
  );
  const crewIds = members.flatMap((member) =>
    member.kind === "crew" && isUuid(member.personId) ? [member.personId] : [],
  );
  const seats = bookingIds.length
    ? await lockSeatRows(
        tx
          .select({ personId: bookings.personId })
          .from(bookings)
          .where(
            and(
              eq(bookings.shopId, shopId),
              eq(bookings.tripId, tripId),
              inArray(bookings.id, bookingIds),
            ),
          )
          .orderBy(asc(bookings.id)),
        { strength: "no key update", noWait: true },
      )
    : [];
  const ids = [
    ...new Set([...crewIds, ...seats.flatMap((seat) => (seat.personId ? [seat.personId] : []))]),
  ];
  if (!ids.length) return;
  await tx
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, ids)))
    .orderBy(asc(peopleWithRemoved.id))
    .for("no key update", { noWait: true });
}

/** Read member identifiers only; names are read after their person locks. */
async function teamMemberRefs(
  tx: Tx,
  shopId: string,
  tripId: string,
  teamId: string,
): Promise<BuddyTeamMemberInput[]> {
  const rows = await tx
    .select({ bookingId: buddyTeamMembers.bookingId, crewPersonId: buddyTeamMembers.crewPersonId })
    .from(buddyTeamMembers)
    .where(
      and(
        eq(buddyTeamMembers.shopId, shopId),
        eq(buddyTeamMembers.tripId, tripId),
        eq(buddyTeamMembers.pairId, teamId),
      ),
    );
  return rows.flatMap<BuddyTeamMemberInput>((row) =>
    row.bookingId
      ? [{ kind: "diver" as const, bookingId: row.bookingId }]
      : row.crewPersonId
        ? [{ kind: "crew" as const, personId: row.crewPersonId }]
        : [],
  );
}

/** Roll back the trip lock before retrying a contended person. */
async function retryTeamMutation<T extends FormBuddyTeamOutcome | BuddyTeamMutationOutcome>(
  db: AppDb,
  run: (tx: Tx) => Promise<T>,
): Promise<T | { ok: false; reason: "busy" | "already_teamed" }> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await db.transaction(run);
    } catch (error) {
      if (violatesUniqueIndex(error, "buddy_team_members_booking_unique"))
        return { ok: false, reason: "already_teamed" };
      if (!isLockWaitRefusal(error)) throw error;
      if (attempt === 2) return { ok: false, reason: "busy" };
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  return { ok: false, reason: "busy" };
}

/** Prove every member is on this boat, by the manifest's and `recordCrewRollCall`'s own rules, and read their names. */
async function resolveMembers(
  tx: Tx,
  shopId: string,
  tripId: string,
  members: readonly BuddyTeamMemberInput[],
): Promise<{ ok: true; members: ResolvedMember[] } | { ok: false; reason: BuddyTeamRefusal }> {
  // Shape-check first: Postgres throws on a malformed uuid, which no refusal code could word.
  if (members.some((m) => !isUuid(m.kind === "diver" ? m.bookingId : m.personId))) {
    return {
      ok: false,
      reason: members.some((m) => m.kind === "diver" && !isUuid(m.bookingId))
        ? "booking_unavailable"
        : "crew_unavailable",
    };
  }
  const bookingIds = members.flatMap((m) => (m.kind === "diver" ? [m.bookingId] : []));
  const crewIds = members.flatMap((m) => (m.kind === "crew" ? [m.personId] : []));

  const seatRows =
    bookingIds.length > 0
      ? await tx
          .select({
            id: bookings.id,
            fullName: peopleWithRemoved.fullName,
            participantType: bookings.participantType,
            identityUnconfirmedAt: bookings.identityUnconfirmedAt,
            identityBookedAs: bookings.identityBookedAs,
          })
          .from(bookings)
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            eq(peopleWithRemoved.id, bookings.personId),
          )
          .where(
            and(
              inArray(bookings.id, bookingIds),
              eq(bookings.shopId, shopId),
              eq(bookings.tripId, tripId),
              seatNotCancelled,
              isNull(peopleWithRemoved.anonymizedAt),
            ),
          )
      : [];
  // Keyed on the returned id, lower-cased, so an upper-cased forged id cannot write nulls into the trail.
  const seatRowsById = new Map(seatRows.map((row) => [row.id.toLowerCase(), row]));

  const crewRows =
    crewIds.length > 0
      ? await tx
          .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
          .from(tripAssignments)
          .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            eq(peopleWithRemoved.id, tripAssignments.personId),
          )
          .where(
            and(
              inArray(tripAssignments.personId, crewIds),
              eq(tripAssignments.tripId, tripId),
              eq(trips.shopId, shopId),
              eq(peopleWithRemoved.shopId, shopId),
            ),
          )
      : [];
  const crewRowsById = new Map(crewRows.map((row) => [row.id.toLowerCase(), row]));

  // Built from returned rows; an unresolved member is a refusal, never an undefined name in the trail.
  const resolved: ResolvedMember[] = [];
  for (const member of members) {
    if (member.kind === "diver") {
      const row = seatRowsById.get(member.bookingId.toLowerCase());
      if (!row) return { ok: false, reason: "booking_unavailable" };
      if (!isDiver(row.participantType)) return { ok: false, reason: "not_a_diver" };
      // A held seat goes on the trail as booked: `memberNames` is frozen, and
      // reaches the incident timeline.
      resolved.push({ kind: "diver", bookingId: row.id, fullName: seatName(row.fullName, row) });
    } else {
      const row = crewRowsById.get(member.personId.toLowerCase());
      if (!row) return { ok: false, reason: "crew_unavailable" };
      resolved.push({ kind: "crew", personId: row.id, fullName: row.fullName });
    }
  }
  return { ok: true, members: resolved };
}

/** Current membership with names, in the act's transaction; cancelled seats included, as rows outlive them. */
async function readTeamMembers(
  tx: Tx,
  shopId: string,
  tripId: string,
  teamId: string,
): Promise<ResolvedMember[]> {
  const crewPeople = alias(includingRemoved(peopleWithRemoved), "crew_people");
  const rows = await tx
    .select({
      bookingId: buddyTeamMembers.bookingId,
      crewPersonId: buddyTeamMembers.crewPersonId,
      diverName: peopleWithRemoved.fullName,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
      crewName: crewPeople.fullName,
    })
    .from(buddyTeamMembers)
    .leftJoin(bookings, eq(bookings.id, buddyTeamMembers.bookingId))
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .leftJoin(crewPeople, eq(crewPeople.id, buddyTeamMembers.crewPersonId))
    .where(
      and(
        eq(buddyTeamMembers.pairId, teamId),
        eq(buddyTeamMembers.shopId, shopId),
        eq(buddyTeamMembers.tripId, tripId),
      ),
    );
  const members: ResolvedMember[] = rows.map((row) =>
    row.bookingId
      ? { kind: "diver", bookingId: row.bookingId, fullName: seatName(row.diverName ?? "", row) }
      : { kind: "crew", personId: mustExist(row.crewPersonId, "id"), fullName: row.crewName ?? "" },
  );
  return sortMembers(members, memberKey);
}

/**
 * Append one act to the trail, by name so it outlives the rows. `memberNames` is the change's fuller side.
 */
async function recordTeamEvent(
  tx: Tx,
  input: {
    shopId: string;
    tripId: string;
    teamId: string;
    action: "formed" | "dissolved" | "member_added" | "member_removed";
    members: readonly ResolvedMember[];
    recordedByPersonId: string;
    occurredAt: Date;
    adultsConfirmed?: boolean;
  },
): Promise<void> {
  // Never record a null name: the trail is never pruned and a null breaks the incident export for good.
  // Throwing aborts the act with its membership rows.
  const memberNames = input.members.map((member) => member.fullName);
  if (memberNames.some((name) => typeof name !== "string" || name.length === 0)) {
    throw new Error("buddy team trail: refusing to record a member with no name");
  }
  await tx.insert(buddyTeamEvents).values({
    shopId: input.shopId,
    tripId: input.tripId,
    pairId: input.teamId,
    action: input.action,
    memberNames,
    recordedByPersonId: input.recordedByPersonId,
    occurredAt: input.occurredAt,
    adultsConfirmed: input.adultsConfirmed ?? false,
  });
}

/** Form a team; refusals are checked before writing and the `booking_id` unique index backs a lost race. */
export async function formBuddyTeam(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    members: readonly BuddyTeamMemberInput[];
    recordedByPersonId: string;
    /** The staffer said everyone is 18 or over where nothing on file says so; written on the trail. */
    adultsConfirmed?: boolean;
    now?: Date;
  },
): Promise<FormBuddyTeamOutcome> {
  const outcome = await retryTeamMutation(db, (tx) => formBuddyTeamInTx(tx, input));
  // Teams render on the manifest, so a change here is exactly what the push
  // signal exists for (ADR 20260726-manifest-push-refresh).
  if (outcome.ok) await publishManifestEvent(db, input.shopId, input.tripId);
  return outcome;
}

async function formBuddyTeamInTx(
  tx: Tx,
  input: {
    shopId: string;
    tripId: string;
    members: readonly BuddyTeamMemberInput[];
    recordedByPersonId: string;
    /** The staffer said everyone is 18 or over where nothing on file says so; written on the trail. */
    adultsConfirmed?: boolean;
    now?: Date;
  },
): Promise<FormBuddyTeamOutcome> {
  // No self-buddying and no duplicates, checked before any query.
  const keys = new Set(input.members.map(memberKey));
  if (keys.size !== input.members.length) return { ok: false, reason: "duplicate_member" };
  // At least two; crew-only teams are fine, since crew have per-person roll call.
  if (input.members.length < MIN_BUDDY_TEAM_SIZE) return { ok: false, reason: "too_few_members" };

  // Team events inform the roster, but their durable recorder attribution is staff-only.
  const staffId = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
  if (!staffId) return { ok: false, reason: "staff_not_found" };
  if (!(await requireScheduledTrip(tx, input.shopId, input.tripId))) {
    return { ok: false, reason: "trip_unavailable" };
  }
  await lockTeamPeople(tx, input.shopId, input.tripId, input.members);
  const resolved = await resolveMembers(tx, input.shopId, input.tripId, input.members);
  if (!resolved.ok) return resolved;

  // Already teamed is refused, never re-teamed; crew are exempt.
  const bookingIds = input.members.flatMap((m) => (m.kind === "diver" ? [m.bookingId] : []));
  if (bookingIds.length > 0) {
    const existing = await tx
      .select({ bookingId: buddyTeamMembers.bookingId })
      .from(buddyTeamMembers)
      .where(inArray(buddyTeamMembers.bookingId, bookingIds))
      .limit(1);
    if (existing.length > 0) return { ok: false, reason: "already_teamed" };
  }

  const teamId = crypto.randomUUID();
  const occurredAt = input.now ?? nowDate();
  await tx.insert(buddyTeamMembers).values(
    resolved.members.map((member) => ({
      shopId: input.shopId,
      tripId: input.tripId,
      pairId: teamId,
      bookingId: member.kind === "diver" ? member.bookingId : null,
      crewPersonId: member.kind === "crew" ? member.personId : null,
      pairedByPersonId: staffId,
      createdAt: occurredAt,
    })),
  );
  await recordTeamEvent(tx, {
    shopId: input.shopId,
    tripId: input.tripId,
    teamId,
    action: "formed",
    members: sortMembers(resolved.members, memberKey),
    recordedByPersonId: staffId,
    occurredAt,
    adultsConfirmed: input.adultsConfirmed,
  });
  return { ok: true, teamId };
}

/** A party one tap may team, or one it left for the divemaster and why. */
export type PartyTeamPlan = {
  /** The same course and diver facts inform manual teams without gating them. */
  departure: PartyDeparture;
  members: Map<string, PartyMember>;
  /** Each live seat's party key: the organizer's booking id, or its own. */
  parties: Map<string, string>;
  /** Diver seats not yet on a team, one list per party one tap would team. */
  teamable: string[][];
  /** Parties teamed only once a staffer confirms all are adults (`partyAgesUnconfirmed`). */
  ageUnconfirmed: string[][];
  /** Parties of two or more it leaves, with the reason the panel says. */
  left: { bookingIds: string[]; reason: PartyLeftReason }[];
  /** Diver seats still to team that came alone. */
  alone: string[];
  /** The name on each seat above, so the panel says the plan's own seats. */
  names: Map<string, string>;
};

/**
 * Who came together and which parties one tap may team (dive-domain review r5-4), one read for button and action.
 * Parties per `partyLeadBookingId` (ADR 20260804-seat-claim-links), divers only; eligibility is `partyLeftReason`.
 */
export async function planPartyTeams(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<PartyTeamPlan> {
  const [departure] = await db
    .select({
      startsAt: trips.startsAt,
      timezone: shops.timezone,
      requireAdultForTeens: shops.requireAdultBuddyForTeens,
      courseId: trips.courseId,
      intro: courses.isIntroCourse,
    })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, trips.shopId)))
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  const plan: PartyTeamPlan = {
    departure: {
      course: departure?.courseId ? { intro: Boolean(departure.intro) } : null,
      requireAdultForTeens: departure?.requireAdultForTeens ?? false,
    },
    members: new Map(),
    parties: new Map(),
    teamable: [],
    ageUnconfirmed: [],
    left: [],
    alone: [],
    names: new Map(),
  };
  if (!departure) return plan;
  const [seats, teamed] = await queryAll(db, [
    () =>
      db
        .select({
          bookingId: bookings.id,
          partyLeadBookingId: bookings.partyLeadBookingId,
          participantType: bookings.participantType,
          status: bookings.status,
          heldAt: bookings.identityUnconfirmedAt,
          declaredMinorAt: bookings.minorDeclaredAt,
          fullName: peopleWithRemoved.fullName,
          dateOfBirth: peopleWithRemoved.dateOfBirth,
          certifications: verifiedLevelCardsOfSeat,
        })
        .from(bookings)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
        )
        .where(
          and(
            eq(bookings.shopId, shopId),
            eq(bookings.tripId, tripId),
            seatNotCancelled,
            isNull(peopleWithRemoved.anonymizedAt),
          ),
        )
        .orderBy(...unshownOrder(asc(bookings.createdAt), asc(bookings.id))),
    () =>
      db
        .select({ bookingId: buddyTeamMembers.bookingId })
        .from(buddyTeamMembers)
        .where(and(eq(buddyTeamMembers.shopId, shopId), eq(buddyTeamMembers.tripId, tripId))),
  ]);
  const onATeam = new Set(teamed.map((row) => row.bookingId));
  const tripDay = calendarDateInTimezone(departure.startsAt, departure.timezone);
  const byParty = new Map<string, { bookingId: string; member: PartyMember }[]>();
  for (const seat of seats) {
    const key = seat.partyLeadBookingId ?? seat.bookingId;
    plan.parties.set(seat.bookingId, key);
    const eligible =
      seat.status === "booked" && seat.heldAt === null && isDiver(seat.participantType);
    if (!eligible) continue;
    const member: PartyMember = {
      age: seat.dateOfBirth ? ageOnDate(seat.dateOfBirth, tripDay) : null,
      declaredMinor: seat.declaredMinorAt !== null,
      verifiedCard: seat.certifications.length > 0,
      certifications: seat.certifications,
    };
    plan.members.set(seat.bookingId, member);
    if (onATeam.has(seat.bookingId)) continue;
    plan.names.set(seat.bookingId, seat.fullName);
    byParty.set(key, [
      ...(byParty.get(key) ?? []),
      {
        bookingId: seat.bookingId,
        member,
      },
    ]);
  }
  for (const party of byParty.values()) {
    const bookingIds = party.map((seat) => seat.bookingId);
    if (party.length < MIN_BUDDY_TEAM_SIZE) {
      plan.alone.push(...bookingIds);
      continue;
    }
    const reason = partyLeftReason(
      plan.departure,
      party.map((seat) => seat.member),
    );
    if (reason) plan.left.push({ bookingIds, reason });
    else if (partyAgesUnconfirmed(party.map((seat) => seat.member))) {
      plan.ageUnconfirmed.push(bookingIds);
    } else plan.teamable.push(bookingIds);
  }
  return plan;
}

/** A party's confirmation token, sorted booking ids: a party that changed since is asked again. */
export function partyConfirmKey(bookingIds: readonly string[]): string {
  return [...bookingIds].sort().join(",");
}

/**
 * "Team up each party": one team per party the plan allows, plus `ageUnconfirmed` parties whose exact
 * {@link partyConfirmKey} was confirmed. Each goes through `formBuddyTeam`. Returns how many formed.
 */
export async function formPartyTeams(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    recordedByPersonId: string;
    confirmedAdultParties?: readonly string[];
    now?: Date;
  },
): Promise<number | "busy"> {
  let formed: number | "busy" = "busy";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      formed = await db.transaction(async (tx) => {
        // A stale form must not bypass a policy enabled while it was open. Hold
        // both the departure and shop policy while deriving and writing teams.
        if (!(await requireScheduledTrip(tx, input.shopId, input.tripId))) return 0;
        await tx
          .select({ id: shops.id })
          .from(shops)
          .where(eq(shops.id, input.shopId))
          .for("no key update", { noWait: true });
        // Lock order: seats, then people, then cards, each sorted; never wait while holding the trip (erasure
        // may need it). A failed attempt rolls back every lock before a bounded retry.
        const seats = await lockSeatRows(
          tx
            .select({ id: bookings.personId })
            .from(bookings)
            .where(and(eq(bookings.shopId, input.shopId), eq(bookings.tripId, input.tripId)))
            .orderBy(asc(bookings.id)),
          { strength: "no key update", noWait: true },
        );
        const seatedPeople = seats.flatMap((seat) => (seat.id ? [seat.id] : []));
        const lockedPeople = await tx
          .select({ id: peopleWithRemoved.id })
          .from(includingRemoved(peopleWithRemoved))
          .where(
            and(
              eq(peopleWithRemoved.shopId, input.shopId),
              inArray(peopleWithRemoved.id, seatedPeople),
            ),
          )
          .orderBy(asc(peopleWithRemoved.id))
          .for("no key update", { noWait: true });
        if (lockedPeople.length) {
          await tx
            .select({ id: cards.id })
            .from(cards)
            .where(
              and(
                eq(cards.shopId, input.shopId),
                eq(cards.kind, "level"),
                inArray(
                  cards.personId,
                  lockedPeople.map((person) => person.id),
                ),
              ),
            )
            .orderBy(asc(cards.id))
            .for("update", { noWait: true });
        }
        const plan = await planPartyTeams(tx, input.shopId, input.tripId);
        const confirmed = new Set(input.confirmedAdultParties ?? []);
        const teamable = [
          ...plan.teamable.map((bookingIds) => ({ bookingIds, adultsConfirmed: false })),
          ...plan.ageUnconfirmed
            .filter((bookingIds) => confirmed.has(partyConfirmKey(bookingIds)))
            .map((bookingIds) => ({ bookingIds, adultsConfirmed: true })),
        ];
        let count = 0;
        for (const { bookingIds, adultsConfirmed } of teamable) {
          const outcome = await formBuddyTeamInTx(tx, {
            shopId: input.shopId,
            tripId: input.tripId,
            members: bookingIds.map((bookingId) => ({ kind: "diver" as const, bookingId })),
            recordedByPersonId: input.recordedByPersonId,
            adultsConfirmed,
            now: input.now,
          });
          if (outcome.ok) count += 1;
        }
        return count;
      });
      break;
    } catch (error) {
      if (violatesUniqueIndex(error, "buddy_team_members_booking_unique")) return 0;
      if (!isLockWaitRefusal(error)) throw error;
      if (attempt === 2) return "busy";
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  if (typeof formed === "number" && formed > 0)
    await publishManifestEvent(db, input.shopId, input.tripId);
  return formed;
}

/** Add one member to a team that already stands. */
export async function addBuddyTeamMember(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    teamId: string;
    member: BuddyTeamMemberInput;
    recordedByPersonId: string;
    now?: Date;
  },
): Promise<BuddyTeamMutationOutcome> {
  const outcome = await retryTeamMutation(db, async (tx): Promise<BuddyTeamMutationOutcome> => {
    const staffId = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
    if (!staffId) return { ok: false, reason: "staff_not_found" };
    if (!(await requireScheduledTrip(tx, input.shopId, input.tripId))) {
      return { ok: false, reason: "trip_unavailable" };
    }
    const refs = await teamMemberRefs(tx, input.shopId, input.tripId, input.teamId);
    await lockTeamPeople(tx, input.shopId, input.tripId, [...refs, input.member]);
    const standing = await readTeamMembers(tx, input.shopId, input.tripId, input.teamId);
    if (standing.length === 0) return { ok: false, reason: "team_not_found" };
    if (standing.some((standingMember) => memberKey(standingMember) === memberKey(input.member))) {
      return { ok: false, reason: "duplicate_member" };
    }
    const resolved = await resolveMembers(tx, input.shopId, input.tripId, [input.member]);
    if (!resolved.ok) return resolved;
    const [member] = resolved.members;
    if (!member) return { ok: false, reason: "booking_unavailable" };
    if (member.kind === "diver") {
      const existing = await tx
        .select({ bookingId: buddyTeamMembers.bookingId })
        .from(buddyTeamMembers)
        .where(eq(buddyTeamMembers.bookingId, member.bookingId))
        .limit(1);
      if (existing.length > 0) return { ok: false, reason: "already_teamed" };
    }
    const occurredAt = input.now ?? nowDate();
    await tx.insert(buddyTeamMembers).values({
      shopId: input.shopId,
      tripId: input.tripId,
      pairId: input.teamId,
      bookingId: member.kind === "diver" ? member.bookingId : null,
      crewPersonId: member.kind === "crew" ? member.personId : null,
      pairedByPersonId: staffId,
      createdAt: occurredAt,
    });
    await recordTeamEvent(tx, {
      shopId: input.shopId,
      tripId: input.tripId,
      teamId: input.teamId,
      action: "member_added",
      members: sortMembers([...standing, member], memberKey),
      recordedByPersonId: staffId,
      occurredAt,
    });
    return { ok: true };
  });
  if (outcome.ok) await publishManifestEvent(db, input.shopId, input.tripId);
  return outcome;
}

/** Remove one member; fewer than two left is refused, since dissolving is its own act. */
export async function removeBuddyTeamMember(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    teamId: string;
    member: BuddyTeamMemberInput;
    recordedByPersonId: string;
    now?: Date;
  },
): Promise<BuddyTeamMutationOutcome> {
  // No trip-status gate: a cancelled or completed trip's team can be taken apart but not rebuilt, and the
  // trail keeps every removal. Tenancy still holds via `shopId` and `tripId`.
  const outcome = await retryTeamMutation(db, async (tx): Promise<BuddyTeamMutationOutcome> => {
    const staffId = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
    if (!staffId) return { ok: false, reason: "staff_not_found" };
    if (!(await lockTeamTrip(tx, input.shopId, input.tripId)))
      return { ok: false, reason: "team_not_found" };
    const refs = await teamMemberRefs(tx, input.shopId, input.tripId, input.teamId);
    await lockTeamPeople(tx, input.shopId, input.tripId, refs);
    const standing = await readTeamMembers(tx, input.shopId, input.tripId, input.teamId);
    if (standing.length === 0) return { ok: false, reason: "team_not_found" };
    if (!standing.some((member) => memberKey(member) === memberKey(input.member))) {
      return { ok: false, reason: "not_a_member" };
    }
    if (standing.length - 1 < MIN_BUDDY_TEAM_SIZE) return { ok: false, reason: "too_few_members" };
    const occurredAt = input.now ?? nowDate();
    await tx
      .delete(buddyTeamMembers)
      .where(
        and(
          eq(buddyTeamMembers.pairId, input.teamId),
          eq(buddyTeamMembers.shopId, input.shopId),
          eq(buddyTeamMembers.tripId, input.tripId),
          input.member.kind === "diver"
            ? eq(buddyTeamMembers.bookingId, input.member.bookingId)
            : eq(buddyTeamMembers.crewPersonId, input.member.personId),
        ),
      );
    // The fuller side of the change: the membership *before* the removal, so
    // the person who left is never lost from the trail.
    await recordTeamEvent(tx, {
      shopId: input.shopId,
      tripId: input.tripId,
      teamId: input.teamId,
      action: "member_removed",
      members: standing,
      recordedByPersonId: staffId,
      occurredAt,
    });
    return { ok: true };
  });
  if (outcome.ok) await publishManifestEvent(db, input.shopId, input.tripId);
  return outcome;
}

/** Dissolve a team: every member row goes together, scoped by shop and trip; the trail entry stays. */
export async function dissolveBuddyTeam(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    teamId: string;
    recordedByPersonId: string;
    now?: Date;
  },
): Promise<BuddyTeamMutationOutcome> {
  const outcome = await retryTeamMutation(db, async (tx): Promise<BuddyTeamMutationOutcome> => {
    const staffId = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
    if (!staffId) return { ok: false, reason: "staff_not_found" };
    if (!(await lockTeamTrip(tx, input.shopId, input.tripId)))
      return { ok: false, reason: "team_not_found" };
    const refs = await teamMemberRefs(tx, input.shopId, input.tripId, input.teamId);
    await lockTeamPeople(tx, input.shopId, input.tripId, refs);
    const standing = await readTeamMembers(tx, input.shopId, input.tripId, input.teamId);
    if (standing.length === 0) return { ok: false, reason: "team_not_found" };
    await tx
      .delete(buddyTeamMembers)
      .where(
        and(
          eq(buddyTeamMembers.pairId, input.teamId),
          eq(buddyTeamMembers.shopId, input.shopId),
          eq(buddyTeamMembers.tripId, input.tripId),
        ),
      );
    await recordTeamEvent(tx, {
      shopId: input.shopId,
      tripId: input.tripId,
      teamId: input.teamId,
      action: "dissolved",
      members: standing,
      recordedByPersonId: staffId,
      occurredAt: input.now ?? nowDate(),
    });
    return { ok: true };
  });
  if (outcome.ok) await publishManifestEvent(db, input.shopId, input.tripId);
  return outcome;
}

/** One member of a team as every reader carries it. */
type TripBuddyTeamMember =
  | {
      kind: "diver";
      bookingId: string;
      fullName: string;
      /** The seat has since been cancelled; the team shows it and can be dissolved. */
      cancelled: boolean;
    }
  | { kind: "crew"; personId: string; fullName: string };

export type TripBuddyTeam = {
  teamId: string;
  createdAt: Date;
  recordedByName: string;
  members: TripBuddyTeamMember[];
};

/**
 * Every team on one trip, cancelled members included and marked. The array index is the team number on the
 * panel and the incident export, so order is: formation time, member names, then `teamId` (the frozen clock
 * ties formation times). Who formed the team, and when, comes from its `formed` event, never a member row.
 */
export async function listTripBuddyTeams(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<TripBuddyTeam[]> {
  // `people` appears three times — the seated diver, the crew member, and the
  // staff member who made the call — so two of the reads need their own alias.
  const crewPeople = alias(includingRemoved(peopleWithRemoved), "crew_people");
  const recordedBy = alias(includingRemoved(peopleWithRemoved), "recorded_by_people");
  const rows = await db
    .select({
      teamId: buddyTeamMembers.pairId,
      createdAt: buddyTeamMembers.createdAt,
      bookingId: buddyTeamMembers.bookingId,
      bookingStatus: bookings.status,
      diverName: peopleWithRemoved.fullName,
      diverPersonId: peopleWithRemoved.id,
      diverMergedInto: peopleWithRemoved.mergedIntoPersonId,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
      crewPersonId: buddyTeamMembers.crewPersonId,
      crewName: crewPeople.fullName,
      recordedByName: recordedBy.fullName,
    })
    .from(buddyTeamMembers)
    .leftJoin(bookings, eq(bookings.id, buddyTeamMembers.bookingId))
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .leftJoin(crewPeople, eq(crewPeople.id, buddyTeamMembers.crewPersonId))
    .innerJoin(recordedBy, eq(recordedBy.id, buddyTeamMembers.pairedByPersonId))
    .where(and(eq(buddyTeamMembers.shopId, shopId), eq(buddyTeamMembers.tripId, tripId)))
    .orderBy(...unshownOrder(asc(buddyTeamMembers.createdAt), asc(buddyTeamMembers.id)));
  // One query per trip; the `formed` event carries the same instant stamped on the member rows.
  const formations = await db
    .select({
      teamId: buddyTeamEvents.pairId,
      occurredAt: buddyTeamEvents.occurredAt,
      recordedByName: peopleWithRemoved.fullName,
    })
    .from(buddyTeamEvents)
    // Inner join is safe: `recorded_by_person_id` is notNull and erasure anonymises rather than deletes.
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, buddyTeamEvents.recordedByPersonId),
    )
    .where(
      and(
        eq(buddyTeamEvents.shopId, shopId),
        eq(buddyTeamEvents.tripId, tripId),
        eq(buddyTeamEvents.action, "formed"),
      ),
    )
    .orderBy(asc(buddyTeamEvents.occurredAt), asc(buddyTeamEvents.seq));
  const formedByTeam = new Map<string, { occurredAt: Date; recordedByName: string }>();
  for (const row of formations) {
    // Earliest wins. A team is formed once, but the trail is append-only and
    // never pruned, so this reader does not get to assume that.
    if (!formedByTeam.has(row.teamId)) formedByTeam.set(row.teamId, row);
  }
  // A cancelled seat left on a merged-away record is named as its survivor.
  const survivorNames = await survivingPersonNames(
    db,
    shopId,
    rows.flatMap((row) => (row.diverMergedInto && row.diverPersonId ? [row.diverPersonId] : [])),
  );
  const byTeam = new Map<string, TripBuddyTeam>();
  for (const row of rows) {
    // Fallback for membership rows that outlived their trail.
    const formed = formedByTeam.get(row.teamId);
    const team = byTeam.get(row.teamId) ?? {
      teamId: row.teamId,
      createdAt: formed?.occurredAt ?? row.createdAt,
      recordedByName: formed?.recordedByName ?? row.recordedByName,
      members: [],
    };
    if (row.bookingId) {
      team.members.push({
        kind: "diver",
        bookingId: row.bookingId,
        fullName: seatName(
          (row.diverPersonId ? survivorNames.get(row.diverPersonId) : undefined) ??
            row.diverName ??
            "",
          row,
        ),
        cancelled: row.bookingStatus === "cancelled",
      });
    } else if (row.crewPersonId) {
      team.members.push({
        kind: "crew",
        personId: row.crewPersonId,
        fullName: row.crewName ?? "",
      });
    }
    byTeam.set(row.teamId, team);
  }
  // Stable member order inside a team, whatever order the rows came back in.
  for (const team of byTeam.values()) {
    team.members = sortMembers(team.members, (member) =>
      member.kind === "diver" ? `booking:${member.bookingId}` : `crew:${member.personId}`,
    );
  }
  // Teams in stable order, keyed by member names in display order: the index is the team number.
  return [...byTeam.values()].sort((left, right) => {
    const byCreated = left.createdAt.getTime() - right.createdAt.getTime();
    if (byCreated !== 0) return byCreated;
    const byMembers = teamNameKey(left).localeCompare(teamNameKey(right));
    return byMembers !== 0 ? byMembers : left.teamId.localeCompare(right.teamId);
  });
}

/** Members' names as one sortable key; `\u0000` keeps "Ana"+"Ben Okafor" apart from "Ana Ben"+"Okafor". */
function teamNameKey(team: TripBuddyTeam): string {
  return team.members.map((member) => member.fullName).join("\u0000");
}

/**
 * Flat CSV member rows in the panel's team order (H-20260916-tiebreaker-user-visible-list): formation, member
 * names, then `pair_id`. Formation is the earliest member row, which matches the event for unextended teams.
 */
export function sortBuddyMemberRowsByTeam<
  T extends { id: string; pairId: string; createdAt: Date },
>(rows: readonly T[], memberName: (row: T) => string): T[] {
  const teams = new Map<string, { pairId: string; formedAt: number; members: T[] }>();
  for (const row of rows) {
    const team = teams.get(row.pairId) ?? {
      pairId: row.pairId,
      formedAt: row.createdAt.getTime(),
      members: [],
    };
    team.formedAt = Math.min(team.formedAt, row.createdAt.getTime());
    team.members.push(row);
    teams.set(row.pairId, team);
  }
  const sorted = [...teams.values()].map((team) => {
    const members = [...team.members].sort((a, b) => {
      const byName = memberName(a).localeCompare(memberName(b));
      return byName !== 0 ? byName : a.id.localeCompare(b.id);
    });
    // `\u0000` between names, as `teamNameKey` above: no name contains it.
    return { ...team, members, nameKey: members.map(memberName).join("\u0000") };
  });
  sorted.sort((left, right) => {
    const byFormed = left.formedAt - right.formedAt;
    if (byFormed !== 0) return byFormed;
    const byMembers = left.nameKey.localeCompare(right.nameKey);
    return byMembers !== 0 ? byMembers : left.pairId.localeCompare(right.pairId);
  });
  return sorted.flatMap((team) => team.members);
}

/** One entry of the append-only pairing trail, oldest first. */
export type TripBuddyTeamEvent = {
  teamId: string;
  action: "formed" | "dissolved" | "member_added" | "member_removed";
  memberNames: string[];
  recordedByName: string;
  /** The recorder said everyone on the team is 18 or over. */
  adultsConfirmed: boolean;
  occurredAt: Date;
  createdAt: Date;
};

/** The whole pairing trail for one departure, for the incident export's roll-call timeline. */
export async function listTripBuddyTeamEvents(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<TripBuddyTeamEvent[]> {
  const rows = await db
    .select({
      teamId: buddyTeamEvents.pairId,
      action: buddyTeamEvents.action,
      memberNames: buddyTeamEvents.memberNames,
      recordedByName: peopleWithRemoved.fullName,
      adultsConfirmed: buddyTeamEvents.adultsConfirmed,
      occurredAt: buddyTeamEvents.occurredAt,
      createdAt: buddyTeamEvents.createdAt,
    })
    .from(buddyTeamEvents)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, buddyTeamEvents.recordedByPersonId),
    )
    .where(and(eq(buddyTeamEvents.shopId, shopId), eq(buddyTeamEvents.tripId, tripId)))
    .orderBy(asc(buddyTeamEvents.occurredAt), asc(buddyTeamEvents.seq));
  return rows.map((row) => ({ ...row, memberNames: row.memberNames ?? [] }));
}

/** Names are replaced, never removed: the team's size is part of the record (20260802-diver-data-erasure). */
export async function redactBuddyTeamNames(
  tx: AppTransaction,
  input: { shopId: string; namePattern: string; replacement: string },
): Promise<number> {
  const redacted = await tx
    .update(buddyTeamEvents)
    .set({
      memberNames: sql`(
        select coalesce(jsonb_agg(
          case when name ~* ${input.namePattern} then to_jsonb(${input.replacement}::text) else to_jsonb(name) end
          order by ord
        ), '[]'::jsonb)
        from jsonb_array_elements_text(${buddyTeamEvents.memberNames}) with ordinality as t(name, ord)
      )`,
    })
    .where(
      and(
        eq(buddyTeamEvents.shopId, input.shopId),
        sql`exists (
          select 1 from jsonb_array_elements_text(${buddyTeamEvents.memberNames}) as t(name)
          where t.name ~* ${input.namePattern}
        )`,
      ),
    )
    .returning({ id: buddyTeamEvents.id });
  return redacted.length;
}
