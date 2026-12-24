import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import { verifiedLevelCardsOfSeat } from "@/db/certifications/card-columns";
import type { AppDb, DbExecutor } from "@/db/client";
import { isLockWaitRefusal } from "@/db/platform/lock-bounds";
import { queryAll, unshownOrder, violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  bookings,
  buddyTeamMembers,
  cards,
  courses,
  includingRemoved,
  peopleWithRemoved,
  shops,
  trips,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  type PartyDeparture,
  type PartyLeftReason,
  type PartyMember,
  partyAgesUnconfirmed,
  partyLeftReason,
} from "@/lib/boarding/party-teams";
import { isDiver } from "@/lib/bookings/participant-types";
import { ageOnDate } from "@/lib/people/age";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { formBuddyTeamInTx, MIN_BUDDY_TEAM_SIZE, requireScheduledTrip } from "./buddy-teams";
import { publishManifestEvent } from "./manifest-events";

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
