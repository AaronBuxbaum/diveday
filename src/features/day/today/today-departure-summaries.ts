import { and, asc, eq, gt, gte, inArray, lte, notExists } from "drizzle-orm";
import {
  listBoardedAtAnyCheckpointByTrip,
  listDepartureCrewRollCallByTrip,
  listDepartureRollCallByTrip,
} from "@/db/boarding/manifests";
import { listTripsReadiness } from "@/db/boarding/readiness";
import { effectiveCausalRowsForDb } from "@/db/boarding/roll-call-causal-store";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import { seatMarks } from "@/db/boarding/roll-call-subject";
import type { AppDb } from "@/db/client";
import {
  boats,
  bookings,
  interests,
  people,
  personRoles,
  rollCallEvents,
  tripAssignments,
  trips,
} from "@/db/schema";
import {
  meetingWindowsByTrip,
  rollCallCurrentDayIndex,
  rollCallDayIndex,
} from "@/db/trips/trip-meeting-windows";
import { boatClashesByTrip, crewClashesByTrip, liveTrip, seatNotCancelled } from "@/db/trips/trips";
import type { HorizonReadinessEvidence } from "@/features/boarding/blockers";
import { diveIntentTallyForTrips } from "@/features/trips/dive-intent";
import { plannedSitesByTrip } from "@/features/trips/trip-planned-sites";
import { latestTripStagesByTrip } from "@/features/trips/trip-stages";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { type CrewIncompleteReason, rollCallCompleteness } from "@/lib/boarding/manifests";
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
  /** The stated seats, as the details form edits them. */
  capacity: number;
  /**
   * The seats on sale: `capacity` capped at the boat's certificate (H-20261009-certificate-caps-seats,
   * `sellableSeats`). Open seats and the readiness bar count against this
   * (#2388), as the booking transaction does.
   */
  sellableCapacity: number;
  /** A practice departure (ADR 20261012-rehearsal-departures). */
  rehearsal: boolean;
  ready: number;
  blocked: number;
  /**
   * Who each of the two blocked groups holds, in roster order. The card's
   * caption names a lone blocked diver outright — the answer, not a door to
   * the list that holds it (design/principles.md #10) — and falls back to the
   * count once naming everyone would be a paragraph.
   *
   * **Split, because the counts are.** This was one flat list while
   * `blockedAboard`/`blockedAshore` were separate numbers, and the card's
   * naming condition read `blocked === 1` — so on a boat with one diver
   * blocked aboard and one blocked ashore it rendered two lines, one person
   * each, both known by name, and named neither (issue #791). Each line asks
   * about its own group now, so its condition is correct on its own.
   */
  blockedAshoreNames: string[];
  boarded: number;
  /**
   * How `blocked` splits once roll call starts, which is what stops the card
   * contradicting itself. `blocked` stays the readiness fact about the whole
   * roster and is the right number for the counts line; these two say which of
   * those divers the *sentence* can still be about (issue #698).
   *
   * - `blockedAboard` — blocked and already on the boat. The more serious of
   *   the two: the gate is behind them, not in front. Boarding a blocked diver
   *   is legitimate (this app informs, never gates), but the screen has to say
   *   what happened.
   * - `blockedAshore` — blocked with no departure result at all, so still
   *   genuinely "cannot board yet".
   *
   * A diver whose latest departure result is `not_boarded` is in **neither**.
   * They never left the dock, and describing their waiver as something to fix
   * before departure is noise on a boat that has sailed.
   */
  blockedAboard: number;
  blockedAshore: number;
  courseTitle: string | null;
  /**
   * The three facts the day spine's station line says about a departure — site
   * · boat · price (ADR 20260827-clearwater-surface-language, decision 4). They
   * are read here, in the one departures pass, rather than by the surface: a
   * station is a *rendering* of this row, and a second query at the page would
   * be a second answer about the same boat.
   *
   * `siteName` is every planned dive's site, distinct and in dive order,
   * joined by commas ("Molasses, French"), and
   * `boatName` is `boats.name` through `trips.boat_id`. All three are null for
   * a departure that has not been given one: a shop may price at the counter,
   * run a shore dive, or not own a hull.
   */
  siteName: string | null;
  boatName: string | null;
  priceCents: number | null;
  crew: { id: string; fullName: string; roles: string[]; staffPhotoPath?: string | null }[];
  /**
   * **The crew half of "is this checkpoint closed", from the one authority.**
   *
   * The card's celebration used to fire on `boarded === booked`, which counts
   * bookings — so Today threw confetti while the manifest, reading the same
   * departure, correctly refused to close a checkpoint with a divemaster
   * unaccounted for. Two surfaces, one fact, two answers (issue #789);
   * `docs/product/glossary.md` is explicit that "divers alone were never the
   * whole boat".
   *
   * Computed by `rollCallCompleteness` in `src/lib/boarding/manifests.ts` — the same
   * call the live manifest and the offline copy make — rather than by a second
   * rule written here, which is how the two came to disagree in the first
   * place.
   */
  crewAccountedFor: boolean;
  /** Why the crew half is open, as a **code**; the UI picks the words. */
  crewReason: CrewIncompleteReason | null;
  /**
   * Where the crew last said this boat was, and when (ADR
   * 20260904-reef-all-the-way-down, Budget rule 4), by `boatStageOf`: the
   * same reading the departure header and the manifest strip print, so the
   * three say one word (UX review 2026-10-10, item 1). Null when nobody has
   * said anything today, which renders nothing.
   */
  stage: TripStageReading | null;
  /**
   * **What the divers aboard came for, as counts** (D12/#1172 with D23/#1183,
   * issue #1386). Empty on a departure nobody answered on — which renders
   * nothing, so a shop that never asks never sees a row about it.
   *
   * Read for the whole day in one query below, never one per station.
   */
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
  /**
   * The reader's own days away that this session meets on (fourth review,
   * item 12; `crewAwayByTrip`). Empty when they are not away. Optional so a
   * summary built elsewhere reads as "not away".
   */
  away?: AvailabilityBlock[];
};

/**
 * **Who is standing in a crew clash on the queue's boats** (H-20260916-may-one-hull-carry, issues #1776
 * and #1814) — one batched read of `crewClashesByTrip` across every departure
 * the queue cares about, never one query per boat.
 *
 * The departures asked about are the queue's own window (`inWindow`) and every
 * one that has started and is not yet home, because a boat out on the water
 * has already fallen out of that forward-looking window — the same reason
 * `listRollCallGaps` runs its own query. The `startsAt`/`endsAt` comparisons
 * below are only the scan's bounds; whether a clash is still ahead, out on the
 * water, or over is decided per leg by `crewClashPhase` (src/features/day/today/today.ts),
 * through `hasSailed` and `hasReturned`.
 *
 * A departure already **home** reports nothing (`crewClashesByTrip` and
 * `crewClashPhase` both ask `hasReturned`). That is a deliberate silence, not
 * coverage elsewhere: a crew member nobody tapped is not a roll-call subject,
 * so neither the roll call nor the close-out will name them afterwards. It is
 * said while the boat is out (#1814) because that is the last moment it can
 * change who is counted aboard.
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
        liveTrip(),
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
  // The departure roll call is read here for every one of these departures,
  // not borrowed from the station reader: a boat that left more than an hour
  // ago is no longer a station, and it is the boat this question is about.
  const [clashes, boatClashes, divers, crew, stages, meetingWindows] = await Promise.all([
    crewClashesByTrip(db, shopId, ids, now),
    // The hull half of the same fault (H-20260916-may-one-hull-carry, issue #2135): one batched read.
    boatClashesByTrip(db, shopId, ids, now),
    listDepartureRollCallByTrip(db, shopId, ids),
    listDepartureCrewRollCallByTrip(db, shopId, ids),
    latestTripStagesByTrip(
      db,
      shopId,
      started.map((trip) => trip.id),
    ),
    meetingWindowsByTrip(db, started),
  ]);
  // Out is the departure phase's own answer (`tripPhaseOf`), the rule
  // `blockedAboardOnBoatsOut` reads too: one rule, one answer. A `home` from
  // the last day brings a boat in; a course whose crew said home after day
  // one is still out on day two. Every row here is short of `hasReturned`
  // (the scan bound), where no other tap can turn a departure Back.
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
    // Every departure that has started and is not home, which is what files a
    // row about it at the desk once it has dropped out of the stations
    // (`assembleDaySpine`). Started is the departure's own `startsAt`, so a
    // course between two of its days still counts as out.
    outTripIds: started.filter(isOut).map((trip) => trip.id),
  };
}

/**
 * How many divers asked for each departure *and* one suggested interest per trip,
 * so a freed seat can be offered to a real person without leaving Today. The
 * suggestion is the one who asked first: a sensible default, not an entitlement
 * and never a ranking by fit (ADR 20260813-wait-list-is-a-lead-list). A diver
 * who holds a seat is not wanting one (an interest is read against the seats, never
 * written by the booking). Name, email and offered stamp ride along so the
 * Today row can offer in one tap and fall back to the composer exactly like the
 * trip page's panel (`OfferSeat`).
 */
export type SeatWantedInterest = {
  interestId: string;
  personName: string;
  personEmail: string | null;
  invitedAt: Date | null;
  /** The seats this interest waits for, themselves included. */
  partySize: number;
};

/**
 * How many want in, and every one of them in the order they asked: the row
 * offers the first whose whole party fits the open seats (dive-domain review
 * of #2656, m2), as the roll does, never "a seat opened" to a party of four
 * for one seat.
 */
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
      personName: people.fullName,
      personEmail: people.email,
    })
    .from(interests)
    .innerJoin(people, eq(people.id, interests.personId))
    // **Read whatever the wait list's switch says** (review 2026-10-23, item
    // 8): a diver already waiting when the shop turned it off stays on Today
    // until someone handles them. The one tap's email is the wait list's own
    // send, so off it falls back to the composer and staff write by hand.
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
    .orderBy(asc(interests.askedAt), asc(people.fullName), asc(interests.id));
  for (const row of rows) {
    if (!row.tripId) continue;
    // Rows arrive oldest-first, so each trip's list is in the order people asked.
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

/**
 * Everything the Today queue needs, in one pass. Every signal is derived from a
 * source-of-truth model, so this never becomes a second place where operational
 * state is decided.
 */
/**
 * How far back a departure may have started and still be out. Two weeks is
 * past any boat day or liveaboard this product schedules; the bound is what
 * lets the read use the `(shop_id, starts_at)` index instead of every past
 * departure the shop has run.
 */
const OUT_LOOKBACK_MS = 14 * 24 * HOUR_MS;

/**
 * The bookings whose standing result at their departure's **last** after-dive
 * checkpoint is `boarded`: counted back aboard with no dive left to make. The
 * newest result per booking wins, so a later `cleared` or `not_boarded`
 * takes the booking back out (the supersession every roll-call reader here
 * applies).
 */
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
      event: rollCallEvents,
      day: rollCallDayIndex(),
      currentDay: rollCallCurrentDayIndex(),
    })
    .from(rollCallEvents)
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        seatMarks(),
        inArray(
          rollCallEvents.tripId,
          departures.map((trip) => trip.id),
        ),
      ),
    )
    .orderBy(...newestMarkFirst());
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
 * **Blocked divers aboard a boat that is still out** (issue #2064).
 *
 * Every other readiness row on Today comes from the forward-looking horizon
 * (`inHorizonReadiness`), which drops a departure an hour after it sails. That
 * is right for an ashore blocker, which nobody can act on once the boat has
 * gone, and wrong for a diver who boarded on a medical hold or with no
 * release: they may be in the water now, which is when their "Aboard" row
 * matters most. So this reads the departures that have left that window and
 * are not back yet, by the departure stage pill's own rule (`tripPhaseOf`: the
 * crew's tap beats the clock, so a late boat stays out and one that tied up
 * early is home), and keeps only divers the crew counted aboard at any of its
 * checkpoints (`listBoardedAtAnyCheckpointByTrip`, issue #2142).
 *
 * **A boarding outranks a later desk cancel**, as it does for the fly-safe
 * reader (issue #1836). Both roll-call writers refuse a cancelled departure, so
 * a standing `boarded` at any checkpoint is older than the cancel and was true when
 * it was made: the people it names are on that boat. A cancelled departure
 * nobody boarded is not out at all, so its rows never leave the week count.
 *
 * Bounded: one trips read on the `(shop_id, starts_at)` index, then the stage,
 * departure roll call and readiness reads keyed on the handful of departures
 * that are out, and nothing at all on a day with no boat out.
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
        // No status filter: a desk cancel written after the boat left does
        // not bring anybody ashore. A cancelled departure stays only when its
        // dock roll call says somebody boarded (below).
        liveTrip(),
        gte(trips.startsAt, new Date(now.getTime() - OUT_LOOKBACK_MS)),
        lte(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  // A departure still inside the horizon is a live station already, and its
  // blocked divers come through the ordinary path with `aboard` set there.
  const candidates = sailed.filter((trip) => !inWindowTripIds.has(trip.id));
  if (candidates.length === 0) return { out: [], blocked: [] };
  const [stages, meetingWindows] = await Promise.all([
    latestTripStagesByTrip(
      db,
      shopId,
      candidates.map((trip) => trip.id),
    ),
    meetingWindowsByTrip(db, candidates),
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
        // Deliberately the scheduled reading even for a cancelled row: the
        // question is whether the boat is on the water, and the roll call
        // below decides whether a cancelled one ever left.
        cancelled: false,
      }) === "aboard",
  );
  if (byClock.length === 0) return { out: [], blocked: [] };
  // Boarded at the dock *or* first counted aboard at a later checkpoint — a
  // diver picked up at the second site is on this boat too (issue #2142).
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
  // The row is about somebody who may be in the water. A diver the crew
  // counted back aboard after the boat's last dive is not, however long the
  // ride home: the evening's "All boats are home" line is drawn from exactly
  // that count, and the two must not disagree.
  const blocked = readiness.filter(
    (row) =>
      row.readiness.status === "blocked" &&
      boardedAnywhere.get(row.booking.tripId)?.has(row.booking.id) === true &&
      !countedBackAfterLastDive.has(row.booking.id),
  );
  return { out, blocked };
}

export type DepartureTrip = HorizonReadinessEvidence["trips"][number];

/**
 * What a departure card reads beyond readiness and the roll call: what its
 * divers came for, the hull it sails on, and who crews it. Shared by today's
 * stations (`getTodayWork`) and tomorrow's (`getShopDayDepartures`), so the two
 * disclosures can never draw a card from different readers.
 */
export async function departureCardFacts(
  db: AppDb,
  shopId: string,
  trips: readonly DepartureTrip[],
  /** The horizon pass's meeting windows: every trip here is one of its trips, so none is read again. */
  meetingWindows: Awaited<ReturnType<typeof meetingWindowsByTrip>>,
) {
  const tripIds = trips.map((t) => t.id);
  // What the divers on these boats came for, as counts (issue #1386).
  // **One query for the whole day**, keyed on the trip ids already in hand —
  // one call per station is the shape this is written to avoid, and the reader
  // leaves departures nobody answered on out of its map entirely, so an
  // absent entry is the ordinary "nobody said" rather than a case to test for.
  //
  // The hull each departure sails on, for the station's meta line.
  // A bounded lookup keyed on the trips already in hand rather than a join
  // widened into `pagedUpcomingTripsWithCounts`: that reader also feeds the
  // public schedule and the booking picker, neither of which has any business
  // knowing a boat's name.
  const boatIds = [
    ...new Set(trips.map((trip) => trip.boatId).filter((id): id is string => Boolean(id))),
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
            personId: people.id,
            fullName: people.fullName,
            staffPhotoPath: people.staffPhotoPath,
            deletedAt: people.deletedAt,
            anonymizedAt: people.anonymizedAt,
            tripRole: tripAssignments.tripRole,
            role: personRoles.role,
          })
          .from(tripAssignments)
          .innerJoin(people, eq(people.id, tripAssignments.personId))
          .leftJoin(personRoles, eq(personRoles.personId, people.id))
          .where(and(inArray(tripAssignments.tripId, tripIds), eq(people.shopId, shopId)))
          // **By name, because otherwise there is no order at all.** Without
          // this the crew line renders in whatever order the database hands
          // back, which is not stable: the same departure read "Keiko Tanaka,
          // Sal Moretti" on one render and "Sal Moretti, Keiko Tanaka" on the
          // next, and a visual baseline caught it flapping between two runs of
          // identical seeded data. A shop reading its own board twice in a
          // morning should not have to wonder what changed. `personId` breaks
          // a tie between two people with the same name, so the order is total
          // rather than merely usually-stable. Matches `listTripCrew`
          // (src/db/trips/trips-crew.ts), which already sorted by name.
          .orderBy(asc(people.fullName), asc(people.id))
      : [],
    plannedSitesByTrip(db, tripIds),
  ]);
  const boatNames = new Map(boatRows.map((row) => [row.id, row.name] as const));

  // What each person is doing on *this* boat when the roster says so, otherwise
  // their standing roles — `effectiveCrewRoles` (src/lib/crew-and-boats/crew-roles.ts), the one
  // definition. This used to be re-implemented inline right here, a sixth copy
  // of a rule that already had a home (review 20260803, D8); the standing role
  // list is true and misleading at once on a board whose whole question is "who
  // is doing what today", so it is worth exactly one implementation.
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

/** One shop-day's departure cards, from facts already read. No queries. */
export function summarizeDepartures(
  trips: readonly DepartureTrip[],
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
  return trips.map((trip) => {
    const rows = readinessByTrip.get(trip.id) ?? [];
    const blockedRows = rows.filter((row) => row.readiness.status === "blocked");
    const rollCall = departureRollCall.get(trip.id) ?? new Map();
    let aboardCount = 0;
    for (const state of rollCall.values()) if (state === "boarded") aboardCount += 1;
    const aboardBlocked = blockedRows.filter((row) => rollCall.get(row.booking.id) === "boarded");
    // `not_boarded` drops out **only once the boat has actually gone.**
    //
    // At the departure checkpoint that result means "never left the dock",
    // which is benign and accounted for — but the control a deckhand taps is
    // labelled "Mark not boarded", and at 07:05 on a 07:30 boat that reads as
    // "isn't aboard yet", not "isn't coming". This card lives from the moment a
    // trip is scheduled until about an hour after it sails, so silencing on the
    // tap alone took the prompt off the front desk 25 minutes before it stopped
    // being fixable (found by `dive-domain-expert` after #698 shipped). The
    // same 1-hour buffer every other "has it sailed" question in this app uses.
    const ashoreBlocked = blockedRows.filter((row) => {
      const result = rollCall.get(row.booking.id);
      if (result === "boarded") return false;
      if (result === undefined) return true;
      return !hasSailed(trip.startsAt, now);
    });
    // The crew list this trip names *now*, each carrying their own departure
    // result — the shape `rollCallCompleteness` requires, so that the verdict
    // Today renders is literally the manifest's own.
    const tripCrew = crewByTrip.get(trip.id) ?? [];
    const crewResults = departureCrewRollCall.get(trip.id) ?? new Map();
    const completeness = rollCallCompleteness({
      checkpoint: "departure",
      totalDivers: rows.length,
      awaiting: rows.filter((row) => rollCall.get(row.booking.id) === undefined).length,
      // Structurally zero at departure — there is no dive to not come back
      // from yet — and passed anyway, because the signature refuses to let a
      // caller quietly omit the half that means somebody is in the water.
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
      // The chip's one rule (`boatStageOf`), read off the raw tap like the
      // header and the manifest strip, so a card cannot say a word the boat's
      // own pages do not.
      stage: boatStageOf({
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        now,
        timeZone,
        stage: stagesByTrip.get(trip.id) ?? null,
        cancelled: false,
        meetingWindows: meetingWindows.get(trip.id),
      }),
      // Absent from the map means nobody aboard answered, and an empty tally is
      // what makes the station render no line at all.
      intents: diveIntents.get(trip.id) ?? [],
    };
  });
}
