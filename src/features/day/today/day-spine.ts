import { countsAsJob } from "@/features/day/today-job";
import type { HandledHelpRequest } from "@/features/messages/help-requests";
import type { CrewIncompleteReason } from "@/lib/boarding/manifest-types";
import { ROLL_CALL_GAPS } from "@/lib/boarding/roll-call-gaps";
import type { TodayActionKind } from "@/lib/day/today-kinds";
import { KIND_SEVERITY } from "@/lib/day/today-kinds";
import type { WelcomeCue } from "@/lib/day/welcome-cue";
import type { SeasonStart } from "@/lib/reports/season";
import { cachedCollator } from "@/lib/time/intl-cache";
import type { DiveIntentCount } from "@/lib/trips/dive-intent";
import type { TripStageReading } from "@/lib/trips/trip-stages";
import { hasSailed } from "@/lib/trips/trips";
import { ACTION_KIND_META } from "./action-kind-meta";
import type { TodayAction } from "./today";

const TONE_RANK: Record<"danger" | "warning" | "neutral", number> = {
  danger: 0,
  warning: 1,
  neutral: 2,
};

export function rowTone(action: TodayAction): "danger" | "warning" | "neutral" {
  return action.tone ?? ACTION_KIND_META[action.kind].tone;
}

export function toneRank(action: TodayAction): number {
  return TONE_RANK[rowTone(action)];
}

/** Danger → warning → quiet, then time-to-departure, then {@link KIND_SEVERITY}, then name, so the order is total. */
export function sortStationRows(actions: readonly TodayAction[]): TodayAction[] {
  return [...actions].sort((a, b) => {
    const tone = toneRank(a) - toneRank(b);
    if (tone !== 0) return tone;
    const due =
      (a.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
      (b.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER);
    if (due !== 0) return due;
    const severity = KIND_SEVERITY[a.kind] - KIND_SEVERITY[b.kind];
    if (severity !== 0) return severity;
    // Rows alike but for their boat read in boat order, never queue-build order.
    return (
      CLOCK_COLLATOR.compare(a.subject, b.subject) ||
      CLOCK_COLLATOR.compare(a.departure?.label ?? "", b.departure?.label ?? "") ||
      CLOCK_COLLATOR.compare(a.departure?.tripId ?? "", b.departure?.tripId ?? "") ||
      CLOCK_COLLATOR.compare(a.id, b.id)
    );
  });
}

/**
 * **The day spine** — ADR 20260827-clearwater-surface-language, decision 4.
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-today.md`, "SpineDeparture".
 */
export type SpineDeparture = {
  tripId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  siteName: string | null;
  courseTitle: string | null;
  boatName: string | null;
  priceCents: number | null;
  capacity: number;
  /** Seats on sale under the boat's certificate (`sellableSeats`); open seats count against it. */
  sellableCapacity: number;
  rehearsal: boolean;
  booked: number;
  rosterSize: number;
  boarded: number;
  blocked: number;
  crew: readonly { fullName: string; staffPhotoPath?: string | null }[];
  /** The crew half of the departure checkpoint; a blocked diver aboard is a `blocked_aboard` row in Needs you. */
  crewAccountedFor: boolean;
  crewReason: CrewIncompleteReason | null;
  /** The crew's own word for where the boat is, via `boatStageOf` (ADR 20260904-reef-all-the-way-down). Null renders nothing, never a word the clock made up. */
  stage?: TripStageReading | null;
  /** What the divers aboard came for, as counts; empty renders nothing. A fact, never a pairing (D23); ranking does not read it. */
  intents?: readonly DiveIntentCount[];
  /** Divers on their first trip with the shop, or back after a long gap. A card line, not a row: a greeting has no done state. */
  welcome?: readonly { name: string; cue: WelcomeCue }[];
};

/** One station: a departure and the work that hangs off it, its fields spread rather than nested. */
export type DayStation = SpineDeparture & {
  crewNames: string[];
  rows: TodayAction[];
};

export type DaySpine = {
  stations: DayStation[];
  /** Rows with no station: unbound rows, rows about a boat out past the spine's window (`SpineWork.outTripIds`), and every open after-dive head count with no station. All rank in Needs you. */
  desk: TodayAction[];
  tomorrow: { stations: DayStation[]; jobs: number };
  week: { jobs: number; rows: TodayAction[] };
  handledHelp: readonly HandledHelpRequest[];
};

/** Start minute, then title, then boat name, then id: ids are minted fresh per seed, so an id tiebreak alone swaps same-minute boats. Every Today ordering reads this. */
export function departureClockOrder<T extends { startsAt: Date; title: string }>(
  idOf: (departure: T) => string,
  boatOf: (departure: T) => string | null | undefined = () => null,
): (a: T, b: T) => number {
  return (a, b) =>
    clockMinute(a.startsAt) - clockMinute(b.startsAt) ||
    CLOCK_COLLATOR.compare(a.title, b.title) ||
    CLOCK_COLLATOR.compare(boatOf(a) ?? "", boatOf(b) ?? "") ||
    CLOCK_COLLATOR.compare(idOf(a), idOf(b));
}

/** Fixed locale so server and spine agree whatever the runtime default. */
const CLOCK_COLLATOR = cachedCollator("en");

/** The clock minute a departure leaves in: "the 2:30 PM" is every boat inside it. */
const clockMinute = (at: Date): number => Math.floor(at.getTime() / 60_000);

export type SpineWork = {
  departures: readonly SpineDeparture[];
  actions: readonly TodayAction[];
  /** Departures started and not home. A row about one with no station is today's work, never the week's. Optional so a test spine can leave it out. */
  outTripIds?: readonly string[];
  handledHelp?: readonly HandledHelpRequest[];
};

/**
 * Open after-dive head counts: a person may be in the water, so with no live station they rank in Needs you whatever the boat's phase or day.
 * Dock-count kinds are paperwork and stay out, or thirty days of them would bury these.
 */
const AFTER_DIVE_ROLL_CALL_KINDS: ReadonlySet<TodayActionKind> = new Set([
  ROLL_CALL_GAPS.missing_diver.todayKind,
  ROLL_CALL_GAPS.missing_crew.todayKind,
  ROLL_CALL_GAPS.after_dive_uncounted.todayKind,
  ROLL_CALL_GAPS.crew_uncounted.todayKind,
]);

function stationFor(departure: SpineDeparture, rows: readonly TodayAction[]): DayStation {
  return {
    ...departure,
    crewNames: departure.crew.map((member) => member.fullName),
    rows: sortStationRows(rows),
  };
}

/**
 * Files today's ranked queue onto today's departures.
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-today.md`, "assembleDaySpine".
 */
export function assembleDaySpine(today: SpineWork, tomorrow: SpineWork): DaySpine {
  const byClock = departureClockOrder<SpineDeparture>(
    (departure) => departure.tripId,
    (departure) => departure.boatName,
  );
  const todayDepartures = [...today.departures].sort(byClock);
  const tomorrowDepartures = [...tomorrow.departures].sort(byClock);

  const stationed = new Set([
    ...todayDepartures.map((departure) => departure.tripId),
    ...tomorrowDepartures.map((departure) => departure.tripId),
  ]);
  const out = new Set(today.outTripIds ?? []);
  const rowsByTrip = new Map<string, TodayAction[]>();
  const desk: TodayAction[] = [];
  const liveTripIds = new Set(todayDepartures.map((departure) => departure.tripId));
  for (const action of today.actions) {
    if (
      !action.departure ||
      (out.has(action.departure.tripId) && !stationed.has(action.departure.tripId)) ||
      (!liveTripIds.has(action.departure.tripId) && AFTER_DIVE_ROLL_CALL_KINDS.has(action.kind))
    ) {
      desk.push(action);
      continue;
    }
    const bucket = rowsByTrip.get(action.departure.tripId);
    if (bucket) bucket.push(action);
    else rowsByTrip.set(action.departure.tripId, [action]);
  }

  const stations = todayDepartures.map((departure) =>
    stationFor(departure, rowsByTrip.get(departure.tripId) ?? []),
  );
  const tomorrowStations = tomorrowDepartures.map((departure) =>
    stationFor(departure, rowsByTrip.get(departure.tripId) ?? []),
  );

  const weekRows = today.actions.filter(
    (action) =>
      action.departure &&
      !stationed.has(action.departure.tripId) &&
      !out.has(action.departure.tripId) &&
      !AFTER_DIVE_ROLL_CALL_KINDS.has(action.kind),
  );

  return {
    stations,
    desk: sortStationRows(desk),
    tomorrow: {
      stations: tomorrowStations,
      jobs: tomorrowStations.reduce(
        (total, station) => total + station.rows.filter(countsAsJob).length,
        0,
      ),
    },
    week: { jobs: weekRows.filter(countsAsJob).length, rows: sortStationRows(weekRows) },
    handledHelp: today.handledHelp ?? [],
  };
}

/** Rostered crew the week's `crew_away` rows name, each counted once. */
export function weekCrewAway(rows: readonly TodayAction[]): number {
  const people = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "crew_away" || !row.crewAway) continue;
    for (const person of row.crewAway.people) people.add(person.personId);
  }
  return people.size;
}

export function weekBoatsNeedingCover(rows: readonly TodayAction[]): number {
  return rows.filter((row) => row.kind === "cover_needed").length;
}

export function spineJobCount(spine: DaySpine): number {
  return (
    spine.stations.reduce((total, station) => total + station.rows.filter(countsAsJob).length, 0) +
    spine.desk.length +
    spine.tomorrow.jobs +
    spine.week.jobs
  );
}

/**
 * **The whole page is empty at once** (principles.md's whole-page-empty rule):
 * no boat on the spine, nothing waiting anywhere on it, and no presence-derived
 * desk row standing in for work the queue cannot see. The home then collapses
 * to a heading, one sentence and the one act available, rather than rendering a
 * spine of empty groups.
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-today.md`, "spineIsQuiet".
 */
export function spineIsQuiet(
  spine: DaySpine,
  deskPresenceRow: boolean,
  dayDepartures: number,
  firstRun = false,
): boolean {
  return (
    !firstRun &&
    spine.stations.length === 0 &&
    dayDepartures === 0 &&
    spineJobCount(spine) === 0 &&
    !deskPresenceRow
  );
}

/**
 * Has the day earned its morning all-clear line (principles.md §3)?
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-today.md`, "todaysBoatsAreClear".
 */
export function todaysBoatsAreClear(spine: DaySpine, blocked = 0): boolean {
  if (spine.stations.length === 0) return false;
  if (spineJobCount(spine) === 0) return false;
  if (blocked > 0) return false;
  if (spine.stations.some((station) => station.blocked > 0)) return false;
  const pressing = (action: TodayAction) => toneRank(action) < TONE_RANK.neutral;
  if (spine.desk.some(pressing)) return false;
  return !spine.stations.some((station) => station.rows.some(pressing));
}

export type NeedsYouLens = {
  /** Trips the reader crews, under the boat lens only. Their rows lead; every other folds except danger rows and rows about the reader. */
  crewedTripIds?: readonly string[];
  readerPersonId?: string;
  drafts?: number;
  paymentsRow?: boolean;
  blocked?: number;
  now: Date;
};

/**
 * **What Needs you holds, read once for every role**.
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-today.md`, "NeedsYouReading".
 */
export type NeedsYouReading = {
  lead: TodayAction[];
  folded: TodayAction[] | null;
  count: number;
  next: DayStation | null;
  dueBeforeNext: number;
  boatsClear: boolean;
};

export function readNeedsYou(spine: DaySpine, lens: NeedsYouLens): NeedsYouReading {
  const crewed = new Set(lens.crewedTripIds ?? []);
  // One Needs you list (ADR 20261001-logbook, decision 4).
  const all = sortStationRows([
    ...spine.stations.flatMap((station) => station.rows),
    ...spine.desk,
  ]);
  // A danger row about any boat never folds: a diver unaccounted for is everyone's to see.
  const crewsToday = spine.stations.some((station) => crewed.has(station.tripId));
  const leads = (action: TodayAction) =>
    !crewsToday ||
    rowTone(action) === "danger" ||
    (action.departure != null && crewed.has(action.departure.tripId)) ||
    (lens.readerPersonId != null && action.staffPersonId === lens.readerPersonId);
  const lead = all.filter(leads);
  const rest = all.filter((action) => !leads(action));
  const paymentsRows = lens.paymentsRow ? 1 : 0;
  const folded = crewsToday && (rest.length > 0 || paymentsRows > 0) ? rest : null;
  const count = lead.filter(countsAsJob).length + (lens.drafts ?? 0) + (folded ? 0 : paymentsRows);
  const next = spine.stations.find((station) => !hasSailed(station.startsAt, lens.now)) ?? null;
  // Every boat at that minute is "the 2:30 PM", so the count cannot change with which sorted first.
  const nextTripIds = new Set(
    next
      ? spine.stations
          .filter((station) => clockMinute(station.startsAt) === clockMinute(next.startsAt))
          .map((station) => station.tripId)
      : [],
  );
  // The blank emergency reference counts too when it names that minute's boat; it files under the desk.
  const dueBeforeNext = next
    ? lead.filter(
        (action) =>
          countsAsJob(action) &&
          (action.departure != null
            ? nextTripIds.has(action.departure.tripId)
            : action.kind === "emergency_card_blank" &&
              action.dueAt != null &&
              clockMinute(action.dueAt) === clockMinute(next.startsAt)),
      ).length
    : count;
  return {
    lead,
    folded,
    count,
    next,
    dueBeforeNext,
    boatsClear: todaysBoatsAreClear(spine, lens.blocked ?? 0),
  };
}

/**
 * **One fact of scale, on the day it is true** — ADR
 * 20260904-reef-all-the-way-down, decision 2, Budget rule 3.
 *
 * Why, at length: `docs/engineering/code-notes/features-day-today-today.md`, "FactOfScale".
 */
export type FactOfScale =
  | { kind: "first_boat"; seasonStart: SeasonStart }
  | {
      kind: "divers";
      count: number;
      diverName: string;
      departureAt: Date;
      seasonStart: SeasonStart;
    };

export function factOfScaleFor(input: {
  seasonStart: SeasonStart;
  diversBefore: number;
  todaySeats: readonly {
    personId: string;
    diverName: string;
    departureAt: Date;
    seenEarlierThisSeason: boolean;
  }[];
  firstBoatOfSeason: boolean;
}): FactOfScale | null {
  if (input.firstBoatOfSeason) return { kind: "first_boat", seasonStart: input.seasonStart };
  // Divers, not seats: a person already counted this season moves the count no further.
  const countedToday = new Set<string>();
  let running = input.diversBefore;
  for (const seat of input.todaySeats) {
    if (seat.seenEarlierThisSeason || countedToday.has(seat.personId)) continue;
    countedToday.add(seat.personId);
    running += 1;
    if (running % FACT_OF_SCALE_EVERY !== 0) continue;
    return {
      kind: "divers",
      count: running,
      diverName: seat.diverName,
      departureAt: seat.departureAt,
      seasonStart: input.seasonStart,
    };
  }
  return null;
}

const FACT_OF_SCALE_EVERY = 100;

/** Needs you, one heading per boat. Groups keep ranked order; rows bound to no departure follow every boat as the desk's group. */
export type NeedsYouGroup = {
  departure: { tripId: string; label: string } | null;
  rows: TodayAction[];
};

export function groupByDeparture(rows: readonly TodayAction[]): NeedsYouGroup[] {
  const boats = new Map<string, NeedsYouGroup>();
  const desk: TodayAction[] = [];
  for (const row of rows) {
    if (!row.departure) {
      desk.push(row);
      continue;
    }
    const group = boats.get(row.departure.tripId);
    if (group) group.rows.push(row);
    else boats.set(row.departure.tripId, { departure: row.departure, rows: [row] });
  }
  const groups = [...boats.values()];
  return desk.length > 0 ? [...groups, { departure: null, rows: desk }] : groups;
}
