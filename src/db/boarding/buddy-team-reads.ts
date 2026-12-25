import { and, asc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { survivingPersonNames } from "@/db/people/people";
import {
  bookings,
  buddyTeamEvents,
  buddyTeamMembers,
  includingRemoved,
  peopleWithRemoved,
} from "@/db/schema";
import { seatName } from "@/lib/bookings/held-seat";
import { sortMembers } from "./buddy-teams";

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
    // biome-ignore lint/plugin/timeLastOrder: with no formed event, a team's first row seen is its earliest; members and teams are ordered on names after grouping
    .orderBy(asc(buddyTeamMembers.createdAt));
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
