import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb, DbExecutor } from "@/db/client";
import { listCrewAvailabilityBlocks } from "@/db/crew-and-boats/crew-requests";
import {
  includingRemoved,
  people,
  peopleWithRemoved,
  tripAssignments,
  tripScheduleDays,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { blockCoversMeetings } from "@/lib/crew-and-boats/crew-requests";
import { shopDayOf } from "@/lib/day/shop-day";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import {
  type DepartureWindow,
  legWindow,
  proposedDepartureWindows,
  windowsOverlap,
} from "./trips-clashes";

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
    .where(and(eq(tripAssignments.tripId, tripId), eq(trips.shopId, shopId)));
  return rows.map((r) => r.personId);
}

/** One crew member the move would put somewhere they cannot be. */
type CrewMoveConflict = {
  personId: string;
  fullName: string;
  /** The other departure they are on, for a clash; absent for a blackout. */
  otherTitle?: string;
  /**
   * Which other departure, for a clash; absent for a blackout. The clash list
   * dedupes on the person-and-departure pair, as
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
 * wrong is one crews click past.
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
        eq(trips.shopId, shopId),
        // A called-off departure holds nobody's day; `crewBusyElsewhere`,
        // `setTripCrew`'s own conflict check, reads it the same way.
        eq(trips.status, "scheduled"),
        ne(trips.id, tripId),
        inArray(tripAssignments.personId, [...crewIds]),
        eq(people.shopId, shopId),
        // The predicate `setTripCrew` refuses on, against the *other* side's
        // own legs where it has them.
        or(...windows.map((day) => windowsOverlap(legWindow(tripScheduleDays, trips), day))),
      ),
    )
    .orderBy(asc(people.fullName), asc(trips.startsAt), asc(trips.title), asc(trips.id));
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
 * **The clash a departure is standing in right now**: no
 * proposed move, no panel open.
 *
 * Why, at length: `docs/engineering/code-notes/db-trips-trips-crew.md`, "crewClashes".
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
 * {@link crewClashes} for many departures in **one query** (H-20260916-may-one-hull-carry):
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
      otherTripId: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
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
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripAssignments.tripId))
    .innerJoin(people, eq(people.id, tripAssignments.personId))
    .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, tripsWithDeleted.id))
    .where(
      and(
        inArray(subject.id, [...tripIds]),
        eq(subject.shopId, shopId),
        // A called-off departure holds nobody's day, on either side.
        eq(subject.status, "scheduled"),
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        eq(people.shopId, shopId),
        windowsOverlap(
          legWindow(tripScheduleDays, tripsWithDeleted),
          legWindow(subjectDay, subject),
        ),
      ),
    )
    .orderBy(
      asc(people.fullName),
      asc(tripsWithDeleted.startsAt),
      asc(tripsWithDeleted.id),
      asc(sql`coalesce(${subjectDay.startsAt}, ${subject.startsAt})`),
      asc(subject.title),
      asc(subject.id),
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
 * **What moving this departure would ask of the people on it**:
 * the part of the move preview that depends on where the boat is going.
 *
 * Two lists, because they are two kinds of fact:
 *
 * - **Double-booked**: on another departure whose window overlaps, inferred
 *   from `trip_assignments`.
 * - **Away**: the crew member told the shop so (`crew_availability_blocks`). It *informs, never
 * gates*, so the crew stay assigned and no clash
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
  // on the name (the shape `crewClashes` keeps): two crew members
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
          .select({ personId: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
          .from(includingRemoved(peopleWithRemoved))
          .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, awayIds)))
          .orderBy(asc(peopleWithRemoved.fullName));

  return { clashes, away: names.map((row) => ({ ...row })) };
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
        eq(trips.shopId, shopId),
        // A called-off departure holds nobody's day, as in
        // `overlappingCrewDepartures` (review 2b).
        eq(trips.status, "scheduled"),
        ne(trips.id, tripId),
        inArray(tripAssignments.personId, [...personIds]),
        or(...days.map((day) => windowsOverlap(legWindow(tripScheduleDays, trips), day))),
      ),
    );
  return new Set(rows.map((row) => row.personId));
}
