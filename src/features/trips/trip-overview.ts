import { canPerson } from "@/db/accounts/authz";
import { ratingCredentialsByPerson } from "@/db/accounts/staff-credentials";
import { openBoardingObservationsByTrip } from "@/db/boarding/boarding-observations";
import {
  getTripRequirements,
  getTripSiteRequirement,
  listTripReadiness,
} from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { listCrewAwayAcknowledgements } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { listCrewAvailabilityBlocks } from "@/db/crew-and-boats/crew-requests";
import { personClashesByTrip } from "@/db/people/person-clashes";
import { flySafeToldUncorrected } from "@/db/safety/fly-safe-correction";
import { listDiveSites } from "@/db/sites/dive-sites";
import { tripBlowoutCause } from "@/db/trips/blowouts";
import {
  boatClashes,
  bookedDiverLanguages,
  crewClashes,
  getTripCrewAssignments,
  getTripSeriesSummary,
  getTripWithBooked,
  listCrewMoveTargets,
  listOffCadenceSeriesTrips,
  listStaff,
  listTripDives,
  listTripScheduleDays,
} from "@/db/trips/trips";
import { type BoatWork, boatWorkFor, readBoatWork } from "@/features/crew-and-boats/boat-work";
import { crewLanguageBriefings } from "@/features/crew-and-boats/crew-languages";
import { shopCrewTarget } from "@/features/crew-and-boats/crew-schedule";
import {
  divemasterRatioGap,
  inWaterDivemasterCount,
} from "@/features/crew-and-boats/divemaster-ratio";
import { crewShiftCoverage } from "@/features/crew-and-boats/staffing";
import { type DepartureCount, departureCounts } from "@/features/trips/departure-counts";
import type { TripSharedReads } from "@/features/trips/trip-shared-reads";
import {
  countBothClaims,
  lapsedRungs,
  lastDayOfDeparture,
  narrowedByLapse,
  rungLostToUnverified,
  unverifiedRungs,
} from "@/lib/crew-and-boats/crew-roles";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds, utcToWallTime } from "@/lib/time/zoned";
import { courseCrewGap, courseSession } from "@/lib/training/course-ratios";
import { summarizeTripDiveSites } from "@/lib/trips/trip-dives";
import { hasReturned } from "@/lib/trips/trips";

/**
 * Everything the trip's Overview page is about, in one call — the third of the
 * five trip surfaces to get the reader `getTripManifests` established.
 *
 * What is deliberately **not** here: the page's sentences. The pulse caption,
 * the over-ratio warning, the under-target note and the identity line under the
 * date are all `t(...)` calls over these numbers, and `src/db` returns codes and
 * data, never sentences (AGENTS.md). The identity facts look like
 * something to move; they are JSX carrying translated copy and links, so what
 * moved is the data they read — `diveSites`, `series`, the course on the trip —
 * and the markup stayed where the translator is.
 *
 * Takes the shop row rather than a shop id, like `getTripPrep`: the caller has
 * already resolved it through `requireShopSurface`, so this removes a duplicate
 * round-trip rather than adding one.
 *
 * Returns `null` when the trip is absent so the page keeps its own `notFound()`.
 */

export type TripOverviewShop = {
  id: string;
  timezone: string;
  rentalItems: string[];
  diversPerDivemaster: number;
  /** Whether the shop plans its crew here (`src/features/crew-and-boats/crew-schedule.ts`). */
  crewScheduleEnabled: boolean;
  /** The shop's own language, which every briefing is already in. */
  defaultLocale: string;
};

export type TripOverview = Awaited<ReturnType<typeof getTripOverview>>;

export async function getTripOverview(
  db: AppDb,
  {
    shop,
    tripId,
    actorPersonId,
    now = nowDate(),
    sharedReads,
  }: {
    shop: TripOverviewShop;
    tripId: string;
    actorPersonId: string;
    now?: Date;
    /**
     * The five reads the trip page shares with `getTripGuests`
     * (`./trip-shared-reads`), when the caller has them in hand or in flight.
     * Omitted, this reads its own, as the print packet's call does.
     */
    sharedReads?: TripSharedReads | null | Promise<TripSharedReads | null>;
  },
) {
  const shared = await sharedReads;
  // Handed reads that found no departure: the answer is already in.
  if (sharedReads !== undefined && shared === null) return null;
  const trip = shared ? shared.trip : await getTripWithBooked(db, shop.id, tripId);
  if (!trip) return null;

  const cancelled = trip.status === "cancelled";
  // "Is this trip behind us?" — with the hour of grace every has-it-ended check
  // carries (the close-out's readiness gate and Today's "home" both add it):
  // boats run late, and the pulse dying at the scheduled minute told a staffer
  // watching a boat still out that there was nothing left to watch. A cancelled
  // departure never sailed at all.
  const departed = !cancelled && hasReturned(trip.endsAt, now);
  // The pulse — the state-of-the-boat strip that opens the page — only beats for
  // a departure that is still ahead: a cancelled or departed trip has no seats to
  // fill or blockers to clear.
  const pulseNeeded = !cancelled && !departed;

  // Every read below is one wave. The reads that wait on an answer from it —
  // the crew's ratings and shifts on who is crewing, the off-cadence list on
  // the series and the permission — chain off their own input inside the wave
  // rather than after the whole of it, and the two clash reads
  // need nothing but the departure.
  const awayBlocksRead = listCrewAvailabilityBlocks(
    db,
    shop.id,
    {
      from: calendarDateInTimezone(trip.startsAt, shop.timezone),
      to: calendarDateInTimezone(new Date(trip.endsAt.getTime() - 1), shop.timezone),
    },
    "dates_only",
  );
  const crewAssignmentsRead = getTripCrewAssignments(db, shop.id, tripId);
  const scheduleDaysRead = listTripScheduleDays(db, shop.id, tripId);
  const canConfigureRead = canPerson(db, shop.id, actorPersonId, "configureTrips");
  const seriesRead = getTripSeriesSummary(db, shop.id, tripId);
  const crewEvidenceRead = Promise.all([crewAssignmentsRead, scheduleDaysRead]).then(
    async ([assignments, days]) => {
      const ids = assignments.map((entry) => entry.personId);
      const [credentials, shiftCoverage] = await Promise.all([
        ratingCredentialsByPerson(db, shop.id, ids),
        // No shifts exist to cover anybody while the crew schedule is off.
        shop.crewScheduleEnabled
          ? crewShiftCoverage(db, shop.id, trip, ids, days.length ? days : [trip])
          : null,
      ]);
      return { credentials, shiftCoverage };
    },
  );
  // Only ever non-empty right after staff narrowed this run's cadence, and only
  // for someone who can act on it — a second query rather than a field on the
  // summary, because it is the one thing here that costs a join and is empty
  // almost always.
  const offCadenceRead = Promise.all([canConfigureRead, seriesRead]).then(
    ([mayConfigure, summary]) =>
      mayConfigure && summary ? listOffCadenceSeriesTrips(db, shop.id, summary.id) : [],
  );

  const pulseReadinessRead = pulseNeeded
    ? Promise.resolve(shared?.readiness ?? listTripReadiness(db, shop.id, tripId))
    : Promise.resolve([]);

  const [
    staff,
    crewAssignments,
    requirement,
    diveSiteList,
    tripDiveList,
    siteRequirement,
    series,
    scheduleDays,
    canConfigure,
    blowoutCalled,
    diverLanguages,
    pulseReadiness,
    pulseWork,
    pulseCounts,
    crewEvidence,
    offCadence,
    clashes,
    hullClashes,
    crewAwayWorking,
    seatClashes,
    dockObservations,
    crewMoveTargets,
  ] = await Promise.all([
    listStaff(db, shop.id),
    crewAssignmentsRead,
    shared ? shared.requirement : getTripRequirements(db, shop.id, tripId),
    listDiveSites(db, shop.id),
    listTripDives(db, shop.id, tripId),
    shared ? shared.siteRequirement : getTripSiteRequirement(db, shop.id, tripId),
    seriesRead,
    scheduleDaysRead,
    canConfigureRead,
    // Whether this trip's cancellation was a called blow-out — the cascade record
    // is the surface a weather morning is worked from, so the trip page must
    // always offer the way back to it (ADR 20260804-blowout-cascade).
    tripBlowoutCause(db, shop.id, tripId),
    bookedDiverLanguages(db, shop.id, tripId),
    // The pulse's facts, read only while the trip is still ahead. All go through
    // the readers their destination surfaces already trust — the departure's
    // one head count (`./departure-counts`) and the prep list's own
    // completeness rule — so the counts on this strip can never disagree with
    // the pages it links to.
    pulseReadinessRead,
    // The boat's work — sizes, nitrox, contacts, open orders — through the
    // one reader Today's rows for this boat read (`./boat-work`), over the
    // same seats, so the band and Today can never count it differently
    pulseReadinessRead.then((rows) =>
      pulseNeeded
        ? readBoatWork(db, shop.id, new Map([[tripId, rows.map((row) => row.booking.id)]]))
        : new Map<string, BoatWork>(),
    ),
    // The head count over the same readiness rows, so its `blocked` is the
    // roster chip's own count of them.
    pulseReadinessRead.then((rows) =>
      pulseNeeded
        ? departureCounts(db, shop.id, [tripId], {
            now,
            readiness: new Map(rows.map((row) => [row.booking.id, row.readiness])),
          })
        : new Map<string, DepartureCount>(),
    ),
    crewEvidenceRead,
    offCadenceRead,
    // Who on this crew is on another departure whose hours overlap this one,
    // and the hull's own clash — see the crew panel's note below.
    crewClashes(db, shop.id, trip.id),
    boatClashes(db, shop.id, trip.id),
    // Who a staffer said is working it anyway, so the crew panel can
    // take it back; only while the boat is still ahead.
    pulseNeeded ? listCrewAwayAcknowledgements(db, shop.id, trip.id) : [],
    // The rest of the departure's conflicts: a person here also
    // on an overlapping departure with a seat on either side, and a diver the
    // desk saw at the dock whose seat has not come back. Both are read from
    // committed rows, so neither can be stale or missing after a move.
    personClashesByTrip(db, shop.id, [trip.id]).then((byTrip) => byTrip.get(trip.id) ?? []),
    openBoardingObservationsByTrip(db, shop.id, [trip.id]).then(
      (byTrip) => byTrip.get(trip.id) ?? [],
    ),
    // The other boats that day a crew member here can be moved to in one step.
    pulseNeeded
      ? listCrewMoveTargets(db, shop.id, trip.id, shopDayBounds(trip.startsAt, shop.timezone), now)
      : [],
  ]);

  // Where this departure goes, composed from the dives already loaded above — no
  // second query, and the same answer the public schedule card gives.
  const diveSites = summarizeTripDiveSites(
    tripDiveList.map(({ dive, diveSite }) => ({
      diveNumber: dive.diveNumber,
      site: diveSite ? { id: diveSite.id, name: diveSite.name } : null,
    })),
  );

  const awayBlocks = await awayBlocksRead;
  const awayPersonIds = [
    ...new Set(
      awayBlocks
        .filter((block) =>
          (scheduleDays.length ? scheduleDays : [trip]).some(
            (day) =>
              block.startsOn <=
                calendarDateInTimezone(new Date(day.endsAt.getTime() - 1), shop.timezone) &&
              block.endsOn >= calendarDateInTimezone(day.startsAt, shop.timezone),
          ),
        )
        .map((block) => block.personId),
    ),
  ];
  const startWall = utcToWallTime(trip.startsAt, shop.timezone);
  // Day one's window, not the trip's whole span: a multi-day departure ends on
  // its *last* day, and the details editor's Departs/Returns boxes describe one
  // day that the day count then repeats.
  const firstDay = scheduleDays[0];
  const endWall = utcToWallTime(firstDay?.endsAt ?? trip.endsAt, shop.timezone);

  // How the boat stands, in the pulse's terms: who still can't board (the roster
  // chips' own rule) and whose rental fit the packer can't pack from yet (the
  // prep list's own rule).
  const work = boatWorkFor(pulseWork, tripId);
  const pulse = {
    blocked: pulseCounts.get(tripId)?.blocked ?? 0,
    boarded: pulseCounts.get(tripId)?.boarded ?? 0,
    /** The boat's work as counts, for `boatWorkItems` (src/features/crew-and-boats/boat-work/rules.ts). */
    work: {
      missingSize: work.missingSize.length,
      kitUnasked: work.kitUnasked.length,
      ungatedNitrox: work.ungatedNitrox.length,
      missingContact: work.missingContact.length,
      openOrders: work.openOrders,
    },
  };

  const crewIds = crewAssignments.map((entry) => entry.personId);
  const tripRoleByPerson = new Map(
    crewAssignments.map((entry) => [entry.personId, entry.tripRole] as const),
  );
  const assignedCrew = staff.filter((entry) => crewIds.includes(entry.person.id));
  // Who counts as an instructor or an in-water certified assistant is
  // `countInWaterCrew` (src/lib/crew-and-boats/crew-roles.ts) — one definition shared with the
  // booking gate, the staffing window, and Today, so a divemaster rostered as
  // this trip's captain stops buying two students' worth of capacity here too
  // (DOM-M3).
  //
  // This page states the supervision claim, so it reads each rostered
  // professional's recorded ratings against the departure's last shop-local
  // day, as Today and the staffing week do. The booking gate on
  // this same trip does not: it sells on the roster's claim (H-20260825-staff-credentials-renewal-clock).
  const { credentials, shiftCoverage } = crewEvidence;
  const divesOn = lastDayOfDeparture(trip.endsAt, shop.timezone);
  const firstCrewDay = calendarDateInTimezone(trip.startsAt, shop.timezone);
  const crewMembers = assignedCrew.map((entry) => ({
    person: entry.person,
    tripRole: tripRoleByPerson.get(entry.person.id) ?? null,
    shopRoles: entry.roles,
    lapsedRungs: lapsedRungs(credentials.get(entry.person.id) ?? [], divesOn, firstCrewDay),
    unverifiedRungs: unverifiedRungs(credentials.get(entry.person.id) ?? [], firstCrewDay),
  }));
  const { supervision: inWaterCrew, roster: rosterInWaterCrew } = countBothClaims(crewMembers);
  // Who a lapse took down a rung, so the Crew panel can say why a list that
  // names an instructor still reads as short.
  const lapsedCrew = crewMembers
    .filter(narrowedByLapse)
    .map((member) => ({ personId: member.person.id, fullName: member.person.fullName }));
  const unverifiedCrew = crewMembers
    .filter((member) => rungLostToUnverified(member) !== null)
    .map((member) => ({ personId: member.person.id, fullName: member.person.fullName }));
  // `courseCrewGap` is the one computation of "does this course session have
  // enough crew", also consumed by the staffing coverage list and the Today
  // queue — `over_ratio` is the visible nudge to fix a ratio-gated session before
  // sailing, never a retroactive block on the bookings already taken.
  // Its students are its divers.
  const crewGap = courseCrewGap({
    course: courseSession(trip.course, trip.diveMode),
    ...inWaterCrew,
    booked: trip.bookedDivers,
  });
  // The shop's own target, measured off the same crew count and reported
  // separately from the two agency gates above — it applies to every departure,
  // course or fun dive, and it refuses nothing.
  const ratioGap = divemasterRatioGap({
    // Divers only (ADR 20261007-participant-types): a snorkeler or a rider is
    // aboard, not supervised underwater.
    divers: trip.bookedDivers,
    divemasterCount: inWaterDivemasterCount(inWaterCrew),
    diversPerDivemaster: shopCrewTarget(shop),
    // A departure the shop has marked self-guided is never short of its own
    // target — the whole point of the mark.
    selfGuided: trip.selfGuided,
  });
  // Same stance as ratioGap above: informs, refuses nothing.
  // Diver languages come only from a first-hand signal (`bookedDiverLanguages`
  // above), so a trip full of divers with no stated preference correctly
  // reports no gap rather than flagging every crew that never recorded
  // English.
  // A shop that keeps no roster is not told nobody aboard speaks German: its
  // crew list is not where it records who sails.
  // Which divers read each language, and who on this crew speaks it
  const languageBriefings = shop.crewScheduleEnabled
    ? crewLanguageBriefings({
        crew: assignedCrew.map((entry) => ({
          name: entry.person.fullName,
          languages: entry.person.spokenLanguages,
        })),
        divers: diverLanguages,
        shopLanguage: (shop.defaultLocale ?? "").split("-")[0] ?? "",
      })
    : { uncovered: [], covered: [] };

  // The other half of the shift <-> crew cross-link: whether each assigned crew
  // member actually has a working shift covering this sailing. `null` — the shop
  // has never scheduled a shift — means the question doesn't apply.
  //
  // Beside it, the clash the crew panel had no way to know about:
  // who on this crew is on another departure whose hours overlap this one. No
  // write door will *create* it — `setTripCrew` and `changeTripCrew` both
  // refuse — so it arrives from a write that moves the boat without reading the
  // roster, and there are three of those rather than the one `moveTrip` this
  // comment used to name (`crewClashes`' own docblock, "Three doors, not one").
  //
  // And the hull's own (H-20260916-may-one-hull-carry): one boat, one departure at a time,
  // asked by the same overlap predicate. The Details form writes `boat_id` and
  // the window with no read of either, so this is the only place that door
  // gets an answer.
  // (All three are read in the wave above.)

  return {
    trip,
    cancelled,
    pulseNeeded,
    staff,
    requirement,
    diveSiteList,
    tripDiveList,
    siteRequirement,
    series,
    scheduleDays,
    canConfigure,
    blowoutCalled,
    offCadence,
    diveSites,
    startWall,
    endWall,
    pulse,
    /**
     * Seats the night-before email told a fly-safe wait and nobody has
     * corrected yet: the Details form warns beside the decompression
     * box. Read off the pulse's seats, so only while the trip is ahead.
     */
    flySafeTold: flySafeToldUncorrected(pulseReadiness.map((row) => row.booking)),
    boatClashes: hullClashes,
    /** People here also on an overlapping departure, a seat on at least one side. */
    seatClashes,
    /** Divers seen at the dock whose seat has not come back yet. */
    dockObservations,
    /** The other departures that day a crew member here can be moved to. */
    crewMoveTargets,
    crew: {
      crewIds,
      tripRoleByPerson,
      inWaterCrew,
      rosterInWaterCrew,
      lapsedCrew,
      unverifiedCrew,
      crewGap,
      ratioGap,
      languageBriefings,
      onShiftIds: shiftCoverage === null ? null : [...shiftCoverage],
      clashes,
      awayWorking: crewAwayWorking,
      awayPersonIds,
      coverPersonIds: crewAssignments
        .filter((entry) => entry.coverAsked)
        .map((entry) => entry.personId),
    },
  };
}
