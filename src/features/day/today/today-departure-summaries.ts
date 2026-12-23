import { and, asc, eq, getViewSelectedFields, gt, gte, inArray, lte, notExists } from "drizzle-orm";
import {
  listBoardedAtAnyCheckpointByTrip,
  listDepartureCrewRollCallByTrip,
  listDepartureRollCallByTrip,
} from "@/db/boarding/manifests";
import { listTripsReadiness } from "@/db/boarding/readiness";
import { effectiveCausalRowsForDb } from "@/db/boarding/roll-call-causal-store";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import type { AppDb } from "@/db/client";
import {
  boats,
  bookings,
  includingRemoved,
  interests,
  peopleWithRemoved,
  personRoles,
  seatMarks,
  tripAssignments,
  trips,
} from "@/db/schema";
import {
  meetingWindowsByTrip,
  rollCallCurrentDayIndex,
  rollCallDayIndex,
} from "@/db/trips/trip-meeting-windows";
import { boatClashesByTrip, crewClashesByTrip, seatNotCancelled } from "@/db/trips/trips";
import type { HorizonReadinessEvidence } from "@/features/boarding/blockers";
import { diveIntentTallyForTrips } from "@/features/trips/dive-intent";
import { plannedSitesByTrip } from "@/features/trips/trip-planned-sites";
import { latestTripStagesByTrip } from "@/features/trips/trip-stages";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import type { CrewIncompleteReason } from "@/lib/boarding/manifest-types";
import { rollCallCompleteness } from "@/lib/boarding/manifests";
import type { AvailabilityBlock } from "@/lib/crew-and-boats/crew-requests";
import { effectiveCrewRoles, groupCrewAssignments } from "@/lib/crew-and-boats/crew-roles";
import type { WelcomeCue } from "@/lib/day/welcome-cue";
import { HOUR_MS } from "@/lib/time/clock";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import type { DiveIntentCount } from "@/lib/trips/dive-intent";
import { boatStageOf, tripPhaseOf } from "@/lib/trips/trip-phase";
import type { TripStageReading } from "@/lib/trips/trip-stages";
import { hasSailed } from "@/lib/trips/trips";
import { siteLine } from "./today-weather";

/** A departure happening today, with just enough to know whether it can sail. */
export type DepartureSummary = {
  tripId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  booked: number;
  capacity: number;
  /** `capacity` capped at the boat's certificate (H-20261009-certificate-caps-seats, `sellableSeats`), as the booking transaction counts. */
  sellableCapacity: number;
  rehearsal: boolean;
  ready: number;
  blocked: number;
  /** Who each blocked group holds, roster order. Split like the counts, so each caption line can name its lone diver. */
  blockedAshoreNames: string[];
  boarded: number;
  /**
   * How `blocked` splits once roll call starts, so the card cannot contradict itself.
   * - `blockedAboard`: blocked and already on the boat (readiness went blocked after boarding, or the crew recorded a physical-only observation); the screen must say so.
   * - `blockedAshore`: blocked with no departure result.
   * A `not_boarded` diver is in neither: they never left the dock.
   */
  blockedAboard: number;
  blockedAshore: number;
  courseTitle: string | null;
  /**
   * Site · boat · price (ADR 20260827-clearwater-surface-language, decision 4), read in this one pass so the station never queries again.
   * `siteName` joins every planned dive's distinct site in dive order. Each is null when the departure has none.
   */
  siteName: string | null;
  boatName: string | null;
  priceCents: number | null;
  crew: { id: string; fullName: string; roles: string[]; staffPhotoPath?: string | null }[];
  /** The crew half of "is this checkpoint closed", from `rollCallCompleteness`, the same call the manifest makes, so Today cannot celebrate while the manifest refuses. */
  crewAccountedFor: boolean;
  crewReason: CrewIncompleteReason | null;
  /** `boatStageOf`, the same word the header and manifest strip print (ADR 20260904-reef-all-the-way-down). Null renders nothing. */
  stage: TripStageReading | null;
  /** What the divers aboard came for, as counts; empty renders nothing. One query for the whole day. */
  intents: DiveIntentCount[] /** Today's divers to greet (`SpineDeparture.welcome`); absent on tomorrow's cards. */;
  welcome?: { name: string; cue: WelcomeCue }[];
};

export type CrewedSessionSummary = {
  tripId: string;
  title: string;
  courseTitle: string | null;
  startsAt: Date;
  booked: number;
  ready: number;
  blocked: number;
  coverAsked?: boolean;
  /** The reader's own days away this session meets on (`crewAwayByTrip`); optional, so absent reads as not away. */
  away?: AvailabilityBlock[];
};

/**
 * Crew clashes on the queue's boats (H-20260916-may-one-hull-carry), one batched read over the window plus every boat still out.
 * The time comparisons are only scan bounds; `crewClashPhase` decides per leg. A home departure reports nothing: this is the last moment it can change who is counted aboard.
 */
export async function standingCrewClashes(
  db: AppDb,
  shopId: string,
  inWindow: readonly {
    id: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
    boatId: string | null;
  }[],
  now: Date,
  timeZone: string,
) {
  const started = await db
    .select({
      id: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      boatId: trips.boatId,
    })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        lte(trips.startsAt, now),
        // Scan bound only: a buffered hour past its return is `hasReturned`.
        gt(trips.endsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const departures = new Map<
    string,
    { id: string; title: string; startsAt: Date; endsAt: Date; boatId: string | null }
  >();
  for (const trip of [...started, ...inWindow]) {
    if (!departures.has(trip.id)) {
      departures.set(trip.id, {
        id: trip.id,
        title: trip.title,
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        boatId: trip.boatId,
      });
    }
  }
  const ids = [...departures.keys()];
  // Read here, not from the station reader: a boat out over an hour is no longer a station, and is the one this asks about.
  const [clashes, boatClashes, divers, crew, stages, meetingWindows] = await Promise.all([
    crewClashesByTrip(db, shopId, ids, now),
    boatClashesByTrip(db, shopId, ids, now),
    listDepartureRollCallByTrip(db, shopId, ids),
    listDepartureCrewRollCallByTrip(db, shopId, ids),
    latestTripStagesByTrip(
      db,
      shopId,
      started.map((trip) => trip.id),
    ),
    meetingWindowsByTrip(
      db,
      shopId,
      started.map((trip) => trip.id),
    ),
  ]);
  // Out is `tripPhaseOf`'s answer, the rule `blockedAboardOnBoatsOut` reads too; a course between days stays out.
  const isOut = (trip: { id: string; startsAt: Date; endsAt: Date }) =>
    tripPhaseOf({
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      now,
      timeZone,
      stage: stages.get(trip.id) ?? null,
      cancelled: false,
      meetingWindows: meetingWindows.get(trip.id),
    }) === "aboard";
  return {
    clashes,
    boatClashes,
    divers,
    crew,
    departures: [...departures.values()],
    // Started and not home: files a row at the desk once out of the stations (`assembleDaySpine`).
    outTripIds: started.filter(isOut).map((trip) => trip.id),
  };
}

/** How many asked for each departure, and every interest, so a freed seat can be offered from Today. First asker is a default, never a ranking (ADR 20260813-wait-list-is-a-lead-list). */
type SeatWantedInterest = {
  interestId: string;
  personName: string;
  personEmail: string | null;
  invitedAt: Date | null;
  partySize: number;
};

/** The row offers the first whose whole party fits the open seats, as the roll does. */
export type SeatWantedFront = { count: number; interests: SeatWantedInterest[] };

export async function seatWantedByTrip(db: AppDb, shopId: string, tripIds: string[]) {
  const fronts = new Map<string, SeatWantedFront>();
  if (tripIds.length === 0) return fronts;
  const rows = await db
    .select({
      tripId: interests.tripId,
      interestId: interests.id,
      invitedAt: interests.offeredAt,
      partySize: interests.partySize,
      personName: peopleWithRemoved.fullName,
      personEmail: peopleWithRemoved.email,
    })
    .from(interests)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, interests.personId))
    // Read whatever the wait list's switch says: a diver already waiting stays until handled; off, the tap falls back to the composer.
    .where(
      and(
        eq(interests.scope, "departure"),
        eq(interests.askedBy, "diver"),
        eq(interests.shopId, shopId),
        inArray(interests.tripId, tripIds),
        notExists(
          db
            .select({ id: bookings.id })
            .from(bookings)
            .where(
              and(
                eq(bookings.tripId, interests.tripId),
                eq(bookings.personId, interests.personId),
                seatNotCancelled,
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(interests.askedAt), asc(peopleWithRemoved.fullName), asc(interests.id));
  for (const row of rows) {
    if (!row.tripId) continue;
    const front = fronts.get(row.tripId) ?? { count: 0, interests: [] };
    front.count += 1;
    front.interests.push({
      interestId: row.interestId,
      personName: row.personName,
      personEmail: row.personEmail,
      invitedAt: row.invitedAt,
      partySize: row.partySize ?? 1,
    });
    fronts.set(row.tripId, front);
  }
  return fronts;
}

/** Everything the Today queue needs, in one pass, derived from source-of-truth models. */
/** Two weeks is past any boat day or liveaboard; the bound keeps the `(shop_id, starts_at)` index. */
const OUT_LOOKBACK_MS = 14 * 24 * HOUR_MS;

/** Bookings whose standing result at the last after-dive checkpoint is `boarded`; the newest result per booking wins. */
async function boardedAfterLastDive(
  db: AppDb,
  shopId: string,
  departures: readonly { id: string; plannedDives: number }[],
): Promise<Set<string>> {
  const counted = new Set<string>();
  if (departures.length === 0) return counted;
  const lastCheckpoint = new Map(
    departures.map((trip) => [trip.id, `after_dive_${Math.max(1, trip.plannedDives)}`]),
  );
  const rows = await db
    .select({
      event: getViewSelectedFields(seatMarks),
      day: rollCallDayIndex(seatMarks),
      currentDay: rollCallCurrentDayIndex(seatMarks),
    })
    .from(seatMarks)
    .where(
      and(
        eq(seatMarks.shopId, shopId),
        inArray(
          seatMarks.tripId,
          departures.map((trip) => trip.id),
        ),
      ),
    )
    .orderBy(...newestMarkFirst(seatMarks));
  const seen = new Set<string>();
  for (const { event, day, currentDay } of await effectiveCausalRowsForDb(db, rows, {
    allSubjectEvents: true,
  })) {
    if (day !== currentDay) continue;
    if (!event.bookingId || event.checkpoint !== lastCheckpoint.get(event.tripId)) continue;
    if (seen.has(event.bookingId)) continue;
    seen.add(event.bookingId);
    if (event.status === "boarded") counted.add(event.bookingId);
  }
  return counted;
}

/**
 * Blocked divers aboard a boat still out past the horizon: they may be in the water, when their "Aboard" row matters most.
 * Out by `tripPhaseOf` (the crew's tap beats the clock); only divers counted aboard at any checkpoint.
 * A boarding outranks a later desk cancel: roll-call writers refuse a cancelled departure, so a standing `boarded` predates it.
 */
export async function blockedAboardOnBoatsOut(
  db: AppDb,
  shopId: string,
  timeZone: string,
  now: Date,
  inWindowTripIds: ReadonlySet<string>,
) {
  const sailed = await db
    .select({
      id: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      status: trips.status,
      plannedDives: trips.plannedDives,
    })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        gte(trips.startsAt, new Date(now.getTime() - OUT_LOOKBACK_MS)),
        lte(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  // A departure inside the horizon already comes through the ordinary path with `aboard` set.
  const candidates = sailed.filter((trip) => !inWindowTripIds.has(trip.id));
  if (candidates.length === 0) return { out: [], blocked: [] };
  const [stages, meetingWindows] = await Promise.all([
    latestTripStagesByTrip(
      db,
      shopId,
      candidates.map((trip) => trip.id),
    ),
    meetingWindowsByTrip(
      db,
      shopId,
      candidates.map((trip) => trip.id),
    ),
  ]);
  const byClock = candidates.filter(
    (trip) =>
      tripPhaseOf({
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        now,
        timeZone,
        stage: stages.get(trip.id) ?? null,
        meetingWindows: meetingWindows.get(trip.id),
        // The scheduled reading even for a cancelled row: the roll call below decides whether it ever left.
        cancelled: false,
      }) === "aboard",
  );
  if (byClock.length === 0) return { out: [], blocked: [] };
  // Boarded at the dock or at a later checkpoint: a diver picked up at the second site is aboard too.
  const boardedAnywhere = await listBoardedAtAnyCheckpointByTrip(
    db,
    shopId,
    byClock.map((trip) => trip.id),
  );
  const out = byClock.filter(
    (trip) => trip.status === "scheduled" || (boardedAnywhere.get(trip.id)?.size ?? 0) > 0,
  );
  if (out.length === 0) return { out: [], blocked: [] };
  const outIds = out.map((trip) => trip.id);
  const [readiness, countedBackAfterLastDive] = await Promise.all([
    listTripsReadiness(db, shopId, outIds, now),
    boardedAfterLastDive(db, shopId, out),
  ]);
  // A diver counted back aboard after the last dive is not in the water; "All boats are home" reads the same count.
  const blocked = readiness.filter(
    (row) =>
      row.readiness.status === "blocked" &&
      boardedAnywhere.get(row.booking.tripId)?.has(row.booking.id) === true &&
      !countedBackAfterLastDive.has(row.booking.id),
  );
  return { out, blocked };
}

export type DepartureTrip = HorizonReadinessEvidence["trips"][number];

/** Card facts beyond readiness and roll call, shared by today's and tomorrow's stations so they read alike. */
export async function departureCardFacts(
  db: AppDb,
  shopId: string,
  departures: readonly DepartureTrip[],
  meetingWindows: Awaited<ReturnType<typeof meetingWindowsByTrip>>,
) {
  const tripIds = departures.map((t) => t.id);
  // Intents: one query for the whole day; an absent entry means nobody said.
  // The hull, by a lookup on the trip ids in hand, not a join into `pagedUpcomingTripsWithCounts`, which feeds public pages.
  const boatIds = [
    ...new Set(departures.map((trip) => trip.boatId).filter((id): id is string => Boolean(id))),
  ];
  const [diveIntents, boatRows, assignments, plannedSites] = await Promise.all([
    diveIntentTallyForTrips(db, shopId, tripIds),
    boatIds.length > 0
      ? db
          .select({ id: boats.id, name: boats.name })
          .from(boats)
          .where(and(eq(boats.shopId, shopId), inArray(boats.id, boatIds)))
      : [],
    tripIds.length > 0
      ? db
          .select({
            tripId: tripAssignments.tripId,
            personId: peopleWithRemoved.id,
            fullName: peopleWithRemoved.fullName,
            staffPhotoPath: peopleWithRemoved.staffPhotoPath,
            deletedAt: peopleWithRemoved.deletedAt,
            anonymizedAt: peopleWithRemoved.anonymizedAt,
            tripRole: tripAssignments.tripRole,
            role: personRoles.role,
          })
          .from(tripAssignments)
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            eq(peopleWithRemoved.id, tripAssignments.personId),
          )
          .leftJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
          .where(
            and(inArray(tripAssignments.tripId, tripIds), eq(peopleWithRemoved.shopId, shopId)),
          )
          // A total order by name then id, matching `listTripCrew`; the database order is not stable.
          .orderBy(asc(peopleWithRemoved.fullName), asc(peopleWithRemoved.id))
      : [],
    plannedSitesByTrip(db, tripIds),
  ]);
  const boatNames = new Map(boatRows.map((row) => [row.id, row.name] as const));

  // `effectiveCrewRoles`, the one definition of what each person does on this boat.
  const namesByPerson = new Map(assignments.map((row) => [row.personId, row.fullName] as const));
  const photosByPerson = new Map(
    assignments
      .filter(
        (row) => !row.deletedAt && !row.anonymizedAt && row.role && STAFF_ROLES.includes(row.role),
      )
      .map((row) => [row.personId, row.staffPhotoPath] as const),
  );
  const rowsByTrip = new Map<string, typeof assignments>();
  for (const row of assignments) {
    const list = rowsByTrip.get(row.tripId) ?? [];
    list.push(row);
    rowsByTrip.set(row.tripId, list);
  }
  const crewByTrip = new Map<
    string,
    { id: string; fullName: string; roles: string[]; staffPhotoPath: string | null }[]
  >();
  for (const [tripId, rows] of rowsByTrip) {
    crewByTrip.set(
      tripId,
      groupCrewAssignments(rows).map((member) => ({
        id: member.personId,
        fullName: namesByPerson.get(member.personId) ?? "",
        staffPhotoPath: photosByPerson.get(member.personId) ?? null,
        roles: effectiveCrewRoles(member),
      })),
    );
  }

  return { diveIntents, boatNames, crewByTrip, meetingWindows, plannedSites };
}

type DepartureCardInputs = Awaited<ReturnType<typeof departureCardFacts>> & {
  readinessByTrip: HorizonReadinessEvidence["readinessByTrip"];
  departureRollCall: Awaited<ReturnType<typeof listDepartureRollCallByTrip>>;
  departureCrewRollCall: Awaited<ReturnType<typeof listDepartureCrewRollCallByTrip>>;
  stagesByTrip: Awaited<ReturnType<typeof latestTripStagesByTrip>>;
  meetingWindows: Awaited<ReturnType<typeof meetingWindowsByTrip>>;
};

export function summarizeDepartures(
  departures: readonly DepartureTrip[],
  inputs: DepartureCardInputs,
  now: Date,
  timeZone: string,
): DepartureSummary[] {
  const {
    readinessByTrip,
    departureRollCall,
    departureCrewRollCall,
    stagesByTrip,
    diveIntents,
    boatNames,
    crewByTrip,
    meetingWindows,
    plannedSites,
  } = inputs;
  return departures.map((trip) => {
    const rows = readinessByTrip.get(trip.id) ?? [];
    const blockedRows = rows.filter((row) => row.readiness.status === "blocked");
    const rollCall = departureRollCall.get(trip.id) ?? new Map();
    let aboardCount = 0;
    for (const state of rollCall.values()) if (state === "boarded") aboardCount += 1;
    const aboardBlocked = blockedRows.filter((row) => rollCall.get(row.booking.id) === "boarded");
    // `not_boarded` drops out only once the boat has gone (the 1-hour buffer): before then "Mark not boarded" can mean "not aboard yet".
    const ashoreBlocked = blockedRows.filter((row) => {
      const result = rollCall.get(row.booking.id);
      if (result === "boarded") return false;
      if (result === undefined) return true;
      return !hasSailed(trip.startsAt, now);
    });
    // Each carrying their own departure result, so Today's verdict is the manifest's own (`rollCallCompleteness`).
    const tripCrew = crewByTrip.get(trip.id) ?? [];
    const crewResults = departureCrewRollCall.get(trip.id) ?? new Map();
    const completeness = rollCallCompleteness({
      checkpoint: "departure",
      totalDivers: rows.length,
      awaiting: rows.filter((row) => rollCall.get(row.booking.id) === undefined).length,
      // Zero at departure, and passed anyway: the signature refuses a caller omitting the half that means somebody is in the water.
      notBackAboard: 0,
      crew: tripCrew.map((member) => {
        const state = crewResults.get(member.id);
        return state ? { rollCall: { state, implied: false } } : {};
      }),
    });
    return {
      tripId: trip.id,
      title: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      booked: trip.booked,
      capacity: trip.capacity,
      sellableCapacity: trip.sellableCapacity,
      rehearsal: trip.isRehearsal,
      ready: rows.filter((row) => row.readiness.status === "ready").length,
      blocked: blockedRows.length,
      boarded: aboardCount,
      blockedAboard: aboardBlocked.length,
      blockedAshore: ashoreBlocked.length,
      blockedAshoreNames: ashoreBlocked.map((row) => row.person.fullName),
      courseTitle: trip.course?.title ?? null,
      siteName: siteLine(plannedSites.get(trip.id)),
      boatName: trip.boatId ? (boatNames.get(trip.boatId) ?? null) : null,
      priceCents: trip.isRehearsal ? null : perDiverBookingPriceCents(trip, trip.course),
      crew: tripCrew,
      crewAccountedFor: completeness.crewAccountedFor,
      crewReason: completeness.crewReason,
      // `boatStageOf`, like the header and the manifest strip.
      stage: boatStageOf({
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        now,
        timeZone,
        stage: stagesByTrip.get(trip.id) ?? null,
        cancelled: false,
        meetingWindows: meetingWindows.get(trip.id),
      }),
      intents: diveIntents.get(trip.id) ?? [],
    };
  });
}
