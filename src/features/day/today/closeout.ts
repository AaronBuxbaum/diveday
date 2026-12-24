import type { MonthlyReport } from "@/features/reports/reporting";
import {
  type CrewRollCallSubject,
  crewIsAccountedFor,
  crewRollCallCounts,
} from "@/lib/boarding/manifests";
import { rollCallCheckpoints } from "@/lib/boarding/roll-call";
import { ROLL_CALL_GAPS, type RollCallGapReason } from "@/lib/boarding/roll-call-gaps";
import type {
  CloseoutDepartureStatus,
  CloseoutPlanChange,
  DayLoadOut,
  DayLoadOutReading,
  OpenCount,
} from "@/lib/day/closeout-kinds";
import { shopDayOf } from "@/lib/day/shop-day";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { boatStageOf, finalHomeSaid, type MeetingWindow } from "@/lib/trips/trip-phase";
import { liveStageOf, type TripStageReading } from "@/lib/trips/trip-stages";
import { hasReturned, hasSailed } from "@/lib/trips/trips";

/** The day's closing state. Why at length: `docs/engineering/code-notes/features-day-today-closeout.md`, "CLOSEOUT_STATUS_RANK". */

/** Page order: loudest first; `startsAt` breaks ties inside a band. */
const CLOSEOUT_STATUS_RANK: Record<CloseoutDepartureStatus, number> = {
  unreconciled: 0,
  still_out: 1,
  count_open: 2,
  not_departed: 3,
  all_home: 4,
};

/** Tone only; the words live in `src/i18n/closeout-labels.ts`. */
export const CLOSEOUT_STATUS_TONES: Record<
  CloseoutDepartureStatus,
  "danger" | "warning" | "neutral" | "positive"
> = {
  unreconciled: "danger",
  still_out: "warning",
  count_open: "warning",
  not_departed: "neutral",
  all_home: "positive",
};

/**
 * Presentation order only, matching the glossary's severity, so a clerical gap never headlines over a
 * missing person.
 */
const GAP_REASON_RANK: Record<RollCallGapReason, number> = {
  missing_diver: 0,
  missing_crew: 1,
  after_dive_uncounted: 2,
  crew_uncounted: 3,
  departure_uncounted: 4,
  no_roll_call: 5,
};

export type CloseoutTripInput = {
  tripId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  booked: number;
  /**
   * The roster less every seat the records place ashore (`seatSailed`). Required, never defaulted to
   * `booked`: the debrief wants the roster, the homecoming wants who sailed.
   */
  sailed: number;
  /** Same person in both roles; back requires positive final evidence in both. */
  physicalOverlap?: { out: number; back: number };
  capacity: number;
  plannedDives: number;
  /** The assigned crew, not whoever has a result: absence is awaiting (`crewIsAccountedFor`). */
  crew: readonly CrewRollCallSubject[];
  /** Read through the staff boat-stage rule. */
  stage?: TripStageReading | null;
  meetingWindows?: readonly MeetingWindow[];
  planChanges?: readonly CloseoutPlanChange[];
  /** Absent is unknown, and unknown never softens an open count. */
  loggedDives?: number;
  /** Here because the evening is the last chance to write it before the recap mails (four hours past the end). */
  recapShoutout: string | null;
  recapSentAt?: Date | null;
  recapAutoSendPaused?: boolean;
  recapAutoSendAt?: Date | null;
  recapFailed?: boolean;
  photos?: {
    id: string;
    imageUrl: string;
    caption: string | null;
    diverName: string;
    bookingId: string;
    /** Its diver shared it with everyone on the boat (H-20261014-share-photo-with-boat). */
    sharedWithBoat?: boolean;
  }[];
  crewPhotos?: {
    id: string;
    imageUrl: string;
  }[];
};

/**
 * The slice of `src/features/boarding/roll-call-gaps.ts`'s `OpenRollCall` this module reads.
 * Structural on purpose: `src/lib` does not import `src/db`, and the gap rows
 * are passed in, never re-derived.
 */
export type CloseoutRollCallGap = {
  tripId: string;
  reason: RollCallGapReason;
  diveNumber: number;
  uncounted: number;
  /**
   * The latest after-dive checkpoint carrying any result, diver or crew, `0`
   * when none. Absent reads as unknown, and an unknown never softens.
   */
  latestMarkedDive?: number;
  /**
   * When the newest standing result at `latestMarkedDive` was taken, diver or
   * crew. Absent or null reads as unknown, and an unknown never
   * softens.
   */
  latestMarkAt?: Date | null;
};

/** How long an open count may sit with no new mark and still read as being taken. A false alarm costs a glance; a false calm costs a missing diver. */
export const OPEN_COUNT_QUIET_MS = 20 * 60 * 1000;

export type CloseoutDeparture = {
  tripId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  booked: number;
  sailed: number;
  /** Same person in both roles; back requires positive final evidence in both. */
  physicalOverlap?: { out: number; back: number };
  capacity: number;
  plannedDives: number;
  crew: readonly CrewRollCallSubject[];
  planChanges: readonly CloseoutPlanChange[];
  status: CloseoutDepartureStatus;
  gapReason: RollCallGapReason | null;
  diveNumber: number;
  uncounted: number;
  /**
   * Set only on a `still_out` count still being taken
   * (`countStillBeingTaken`): who is still to mark at `diveNumber`, each half
   * apart, so the station never folds a crew member into "people".
   */
  openCount?: OpenCount;
  recapShoutout: string | null;
  recapSentAt: Date | null;
  recapAutoSendPaused: boolean;
  recapAutoSendAt: Date | null;
  recapFailed: boolean;
  /** Behind the shop, as `sendDueRecaps` reads it. Only a returned boat is offered the recap note. */
  ended: boolean;
  photos: {
    id: string;
    imageUrl: string;
    caption: string | null;
    diverName: string;
    bookingId: string;
    /** Its diver shared it with everyone on the boat (H-20261014-share-photo-with-boat). */
    sharedWithBoat?: boolean;
  }[];
  crewPhotos: {
    id: string;
    imageUrl: string;
  }[];
};

export type DayCloseoutState = {
  shopDay: string;
  departures: CloseoutDeparture[];
  /**
   * The demo's last completed dusk boat outside booth hours. Kept separate
   * from `departures` so yesterday's counts never affect today's totals.
   */
  carryover?: StationClose;
  /**
   * Tomorrow's tanks and rental pieces (`dayLoadOut`), read only once every
   * departure today has settled; absent or null otherwise.
   */
  tomorrow?: DayLoadOutReading | null;
};

/**
 * How one departure reads tonight: unresolved roll calls first, then the
 * staff boat reading, with the clock as fallback when no crew word speaks.
 */
function departureStatus(
  trip: CloseoutTripInput,
  gap: CloseoutRollCallGap | undefined,
  tripGaps: readonly CloseoutRollCallGap[],
  now: Date,
  timeZone: string,
  historical: boolean,
): Pick<CloseoutDeparture, "status" | "gapReason" | "diveNumber" | "uncounted" | "openCount"> {
  if (gap) {
    // **A count still being taken at sea is not a count never closed**
    // within the narrow window
    // `countStillBeingTaken` names. The open checkpoint and its count stay on
    // the departure, so the station says so and links to it.
    if (countStillBeingTaken(trip, gap, tripGaps, now, timeZone, historical)) {
      return {
        status: "still_out",
        gapReason: null,
        diveNumber: gap.diveNumber,
        uncounted: gap.uncounted,
        openCount: {
          people: openAt(tripGaps, "after_dive_uncounted"),
          crew: openAt(tripGaps, "crew_uncounted"),
        },
      };
    }
    return {
      status: ROLL_CALL_GAPS[gap.reason].personMayBeInWater ? "unreconciled" : "count_open",
      gapReason: gap.reason,
      diveNumber: gap.diveNumber,
      uncounted: gap.uncounted,
    };
  }
  const none = { gapReason: null, diveNumber: 0, uncounted: 0 };
  if (!hasSailed(trip.startsAt, now)) {
    return { status: "not_departed", ...none };
  }
  // A completed head count means everybody is back aboard, not that the
  // boat reached the dock. Use the same crew word as the roster and Today’s
  // boats-out reading, including when the scheduled return is overdue.
  const reading = {
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    now,
    timeZone,
    stage: trip.stage ?? null,
    cancelled: false,
    meetingWindows: trip.meetingWindows,
  };
  const recorded = boatStageOf(reading);
  if (
    (recorded && recorded.stage !== "home") ||
    (!hasReturned(trip.endsAt, now) && !finalHomeSaid(reading))
  ) {
    return { status: "still_out", ...none };
  }
  return { status: "all_home", ...none };
}

/** The after-dive gaps that are an unfinished count, not a person recorded not back aboard. */
const UNFINISHED_COUNT_REASONS: ReadonlySet<RollCallGapReason> = new Set([
  "after_dive_uncounted",
  "crew_uncounted",
]);

/** The after-dive gaps that mean a person was recorded not back aboard. */
const NOT_BACK_ABOARD_REASONS: ReadonlySet<RollCallGapReason> = new Set([
  "missing_diver",
  "missing_crew",
]);

/**
 * **Whether an open after-dive count is a count still being taken**. Every check
 * must pass; any doubt reads the gap loud, which is the safe direction.
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-closeout.md`, "countStillBeingTaken".
 */
function countStillBeingTaken(
  trip: CloseoutTripInput,
  gap: CloseoutRollCallGap,
  tripGaps: readonly CloseoutRollCallGap[],
  now: Date,
  timeZone: string,
  historical: boolean,
): boolean {
  if (!UNFINISHED_COUNT_REASONS.has(gap.reason)) return false;
  if (tripGaps.some((other) => NOT_BACK_ABOARD_REASONS.has(other.reason))) return false;
  for (const other of tripGaps) {
    if (!UNFINISHED_COUNT_REASONS.has(other.reason)) return false;
    if (other.latestMarkedDive === undefined) return false;
    if (other.diveNumber !== other.latestMarkedDive) return false;
    if (other.diveNumber !== gap.diveNumber) return false;
    if (!markedWithinQuietWindow(other.latestMarkAt, now)) return false;
  }
  if (historical) return false;
  if (!hasSailed(trip.startsAt, now)) return false;
  if (now.getTime() >= trip.endsAt.getTime()) return false;
  if (
    liveStageOf(
      trip.stage ?? null,
      {
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        timeZone,
        meetingWindows: trip.meetingWindows,
      },
      now,
    )?.stage === "home"
  )
    return false;
  const today = shopDayOf(now, timeZone);
  if (shopDayOf(trip.startsAt, timeZone) !== today) return false;
  if (shopDayOf(trip.endsAt, timeZone) !== today) return false;
  if (gap.latestMarkedDive === undefined || gap.latestMarkedDive !== gap.diveNumber) return false;
  if (trip.loggedDives === undefined || trip.loggedDives > gap.diveNumber) return false;
  return true;
}

/** Whether `markAt` is a real time no later than `now` and inside `OPEN_COUNT_QUIET_MS` of it. */
function markedWithinQuietWindow(markAt: Date | null | undefined, now: Date): boolean {
  if (!markAt) return false;
  const quietFor = now.getTime() - markAt.getTime();
  if (!Number.isFinite(quietFor)) return false;
  return quietFor >= 0 && quietFor < OPEN_COUNT_QUIET_MS;
}

/** The open count of one half (`reason`) on a trip's gaps; `0` when that half has none. */
function openAt(
  tripGaps: readonly CloseoutRollCallGap[],
  reason: "after_dive_uncounted" | "crew_uncounted",
): number {
  return tripGaps
    .filter((other) => other.reason === reason)
    .reduce((total, other) => total + other.uncounted, 0);
}

/**
 * Assemble the day's closing state from what the source-of-truth modules
 * already found. `trips` is today's departures in the shop's own calendar day
 * (the db half queries by `shopDayBounds`); `gaps` may cover the whole shop
 * (they are filtered per trip here).
 */
export function assembleDayCloseout(input: {
  trips: readonly CloseoutTripInput[];
  gaps: readonly CloseoutRollCallGap[];
  timeZone: string;
  now?: Date;
  shopDay?: string;
  /** A past day's record (`pastDayCloseout`): an open count never softens on it. */
  historical?: boolean;
}): DayCloseoutState {
  const now = input.now ?? nowDate();
  const shopDay = input.shopDay ?? shopDayOf(now, input.timeZone);

  const worstGapByTrip = new Map<string, CloseoutRollCallGap>();
  const gapsByTrip = new Map<string, CloseoutRollCallGap[]>();
  for (const gap of input.gaps) {
    gapsByTrip.set(gap.tripId, [...(gapsByTrip.get(gap.tripId) ?? []), gap]);
    const current = worstGapByTrip.get(gap.tripId);
    if (!current || GAP_REASON_RANK[gap.reason] < GAP_REASON_RANK[current.reason]) {
      worstGapByTrip.set(gap.tripId, gap);
    }
  }

  const departures = input.trips
    .map((trip) => ({
      tripId: trip.tripId,
      title: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      booked: trip.booked,
      sailed: trip.sailed,
      physicalOverlap: trip.physicalOverlap,
      capacity: trip.capacity,
      plannedDives: trip.plannedDives,
      crew: trip.crew,
      planChanges: trip.planChanges ?? [],
      recapShoutout: trip.recapShoutout,
      recapSentAt: trip.recapSentAt ?? null,
      recapAutoSendPaused: trip.recapAutoSendPaused ?? false,
      recapAutoSendAt: trip.recapAutoSendAt ?? null,
      recapFailed: trip.recapFailed ?? false,
      ended: trip.endsAt <= now,
      photos: trip.photos ?? [],
      crewPhotos: trip.crewPhotos ?? [],
      ...departureStatus(
        trip,
        worstGapByTrip.get(trip.tripId),
        gapsByTrip.get(trip.tripId) ?? [],
        now,
        input.timeZone,
        input.historical === true,
      ),
    }))
    .sort(
      (a, b) =>
        CLOSEOUT_STATUS_RANK[a.status] - CLOSEOUT_STATUS_RANK[b.status] ||
        a.startsAt.getTime() - b.startsAt.getTime() ||
        a.title.localeCompare(b.title),
    );

  return {
    shopDay,
    departures,
  };
}

/** One departure as the evening reads it (ADR 20260827-clearwater-surface-language, decision 4): a reduced reading of the morning's station. */
export type StationClose = {
  tripId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  /** Settles when the head count closed or the scheduled return is an hour past ({@link DEPARTURE_BUFFER_MS}); until then the day cannot close. */
  settled: boolean;
  status: CloseoutDepartureStatus;
  gapReason: RollCallGapReason | null;
  diveNumber: number;
  uncounted: number;
  openCount?: OpenCount;
  booked: number;
  /** The divers this station sent out (`CloseoutTripInput.sailed`); homecoming numbers use this, never `booked`, so day and station agree. */
  sailed: number;
  /** Same person in both roles; back requires positive final evidence in both. */
  physicalOverlap?: { out: number; back: number };
  /**
   * {@link sailed} less the headline gap's count. Only an after-dive gap subtracts; a dock gap is paperwork, said through `status`.
   * `listRollCallGaps` emits at most one diver row per trip, so two different missing divers read one too high: safe, since such a station is `unreconciled`.
   */
  back: number;
  /** Assigned crew less those recorded ashore at the dock (`crewAshore`): a swapped divemaster stays assigned forever and must not count out and back. */
  crewSailed: number;
  /** Same predicate as the manifest ({@link crewIsAccountedFor}); false when no crew is named or no crew roll call was taken, so the sentence stays diver-only. */
  crewAccountedFor: boolean;
  crewBack: number;
  planChanges: readonly CloseoutPlanChange[];
  recapSentAt: Date | null;
  ended: boolean;
};

/** The day's closing state as the spine renders it: every number is a sum of what {@link assembleDayCloseout} decided, never a second reading. */
export type EveningClose = {
  stations: StationClose[];
  carryover?: StationClose;
  /** At least one departure and every one settled. While one boat is out there are no takings and nothing says the day is over. */
  closing: boolean;
  /** Souls the day sent out, divers and crew (ADR 20260904-reef-all-the-way-down); not a sum of seats, which would leave the crew out. */
  out: number;
  back: number;
  /** Divers who sailed, not seats sold (`seatSailed`): a `not_boarded` or `no_show` seat must not count out and back. */
  divers: number;
  /** The crew the boats carried, never the crew rostered ({@link StationClose.crewSailed}). */
  crew: number;
  /**
   * The day is closing and every head count closed clean; derived, never stored; `out` must be positive.
   * Why, at length: `docs/engineering/code-notes/features-day-today-closeout.md`, "allHome".
   */
  allHome: boolean;
  /** Tomorrow's tanks and rental pieces, said once `loadOutDue`; null before then or with no departure tomorrow. */
  tomorrow: DayLoadOutReading | null;
};

/** Join the day's departures to the clock. `departures` covers the whole shop day, so a dawn boat still has a station at night, unlike the forward-looking morning reader. */
export function assembleEveningClose(
  departures: readonly CloseoutDeparture[],
  now: Date = nowDate(),
  /** `DayCloseoutState.tomorrow`; said once `loadOutDue`. */
  tomorrow: DayLoadOutReading | null = null,
  carryover?: StationClose,
): EveningClose {
  const stations: StationClose[] = departures
    .map((departure) => {
      const settled = departure.status === "all_home" || hasReturned(departure.endsAt, now);
      const missing =
        departure.gapReason !== null && ROLL_CALL_GAPS[departure.gapReason].personMayBeInWater
          ? departure.uncounted
          : 0;
      // The trip plan's last checkpoint, never a hand-built `after_dive_N` (`rollCallCheckpoints`).
      const closingCheckpoint = rollCallCheckpoints(departure.plannedDives).at(-1) ?? "departure";
      const crewCounts = crewRollCallCounts(closingCheckpoint, departure.crew);
      // Count who was carried: a hand recorded ashore at the dock is neither out nor back, matching `crewIsAccountedFor`.
      const crewSailed = Math.max(0, crewCounts.crewAssigned - crewCounts.crewAshore);
      return {
        tripId: departure.tripId,
        title: departure.title,
        startsAt: departure.startsAt,
        endsAt: departure.endsAt,
        settled,
        status: departure.status,
        gapReason: departure.gapReason,
        diveNumber: departure.diveNumber,
        uncounted: departure.uncounted,
        ...(departure.openCount ? { openCount: departure.openCount } : {}),
        booked: departure.booked,
        sailed: departure.sailed,
        physicalOverlap: departure.physicalOverlap,
        back: Math.max(0, departure.sailed - missing),
        crewSailed,
        crewAccountedFor: crewIsAccountedFor(closingCheckpoint, departure.crew),
        crewBack: Math.max(0, crewSailed - crewCounts.crewNotBackAboard),
        planChanges: departure.planChanges,
        recapSentAt: departure.recapSentAt,
        ended: departure.ended,
      };
    })
    .sort(
      (a, b) =>
        a.startsAt.getTime() - b.startsAt.getTime() ||
        a.endsAt.getTime() - b.endsAt.getTime() ||
        // Title before id: ids are minted fresh by every seed, so an id
        // tiebreak alone swaps two same-minute boats from one load to the next.
        a.title.localeCompare(b.title) ||
        a.tripId.localeCompare(b.tripId),
    );
  const divers = stations.reduce((total, station) => total + station.sailed, 0);
  const crew = stations.reduce((total, station) => total + station.crewSailed, 0);
  const out = stations.reduce(
    (total, station) =>
      total + station.sailed + station.crewSailed - (station.physicalOverlap?.out ?? 0),
    0,
  );
  const back = stations.reduce(
    (total, station) =>
      total + station.back + station.crewBack - (station.physicalOverlap?.back ?? 0),
    0,
  );
  const closing =
    stations.length > 0 &&
    stations.every((station) => station.settled && station.status !== "still_out");
  const allHome =
    closing &&
    out > 0 &&
    out === back &&
    stations.every((station) => station.status === "all_home") &&
    stations.every((station) => station.crewAccountedFor);
  return {
    stations,
    closing,
    out,
    back,
    divers,
    crew,
    allHome,
    tomorrow: loadOutDue(departures, now) ? tomorrow : null,
    ...(carryover ? { carryover } : {}),
  };
}

/** Once the clock is past today's last scheduled return, or on a day with none; not "every boat settled", so a boatless day before a full one still gets the count. */
export function loadOutDue(departures: readonly { endsAt: Date }[], now: Date): boolean {
  return departures.every((departure) => now.getTime() >= departure.endsAt.getTime());
}

/**
 * **What today made** — the day's takings, as the evening reads them.
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-closeout.md`, "dayTakings".
 */
export function dayTakings(
  report: Pick<MonthlyReport, "revenueCents" | "tipsCents" | "importedFinancialRecordCount">,
  boatTips: readonly BoatTips[] = [],
): DayTakings | null {
  if (report.revenueCents === 0 && report.tipsCents === 0) return null;
  return {
    revenueCents: report.revenueCents,
    tipsCents: report.tipsCents,
    importedRecordCount: report.importedFinancialRecordCount,
    boatTips: report.tipsCents === 0 ? [] : [...boatTips],
  };
}

/** One departure's paid tips (`tipsByDeparture`), the per-boat line under the day's tips. */
export type BoatTips = { tripId: string; startsAt: Date; label: string; cents: number };

export type DayTakings = {
  /** `getMonthlyReport`'s net figure over the shop day. Booking money is bucketed by `trips.startsAt`; imported history by its own `occurred_on`, so a boatless day can carry a figure. */
  revenueCents: number;
  tipsCents: number;
  boatTips: BoatTips[];
  /** Unverified imported rows inside `revenueCents`, named where the figure is read, as on the month's revenue card. */
  importedRecordCount: number;
};

/** Noon on the shop's next calendar day in its own zone: noon so a daylight-saving jump cannot cross the boundary. */
export function tomorrowNoon(now: Date, timeZone: string): Date {
  const wall = utcToWallTime(now, timeZone);
  const next = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + 1));
  return wallTimeToUtc(
    {
      year: next.getUTCFullYear(),
      month: next.getUTCMonth() + 1,
      day: next.getUTCDate(),
      hour: 12,
      minute: 0,
    },
    timeZone,
  );
}

/** One departure's share of a day's load-out, as its own Gear tab counts it. */
export type DepartureLoadOut = {
  /** `buildDivePrepChecklist`'s tanks: (divers + diving crew) × dives. */
  tanks: { total: number; air: number; nitrox: number };
  lines: readonly { count: number; notOffered: boolean }[];
};

/**
 * Tomorrow's departures added together; null with no departure.
 * A count, never a fill log (H-20260730-nitrox-fill-station-procedure): every cylinder is still analyzed and signed for at the fill station.
 * Rental pieces exclude any the shop no longer offers (`notOffered`).
 */
export function dayLoadOut(departures: readonly DepartureLoadOut[]): DayLoadOut | null {
  if (departures.length === 0) return null;
  const tanks = { total: 0, air: 0, nitrox: 0 };
  let rentalPieces = 0;
  for (const departure of departures) {
    tanks.total += departure.tanks.total;
    tanks.air += departure.tanks.air;
    tanks.nitrox += departure.tanks.nitrox;
    for (const line of departure.lines) if (!line.notOffered) rentalPieces += line.count;
  }
  return { departures: departures.length, tanks, rentalPieces };
}
