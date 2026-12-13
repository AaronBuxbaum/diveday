import { countsAsJob } from "@/features/day/today-job";
import type { HandledHelpRequest } from "@/features/messages/help-requests";
import type { CrewIncompleteReason } from "@/lib/boarding/manifest-types";
import { ROLL_CALL_GAP_KINDS } from "@/lib/boarding/roll-call-gaps";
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

/** Tone first: danger, then warning, then everything quiet. */
const TONE_RANK: Record<"danger" | "warning" | "neutral", number> = {
  danger: 0,
  warning: 1,
  neutral: 2,
};

/** A row's tone: its kind's, unless a merged row carries a louder one (`TodayAction.tone`). */
export function rowTone(action: TodayAction): "danger" | "warning" | "neutral" {
  return action.tone ?? ACTION_KIND_META[action.kind].tone;
}

export function toneRank(action: TodayAction): number {
  return TONE_RANK[rowTone(action)];
}

/**
 * Severity order inside one station: danger → warning → quiet, then by
 * time-to-departure, then by how long the fix takes to land
 * ({@link KIND_SEVERITY}), then by name so the order is total rather than
 * merely usually-stable.
 */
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
    // Two rows alike in everything but their boat (two 2:30 PM departures each
    // short the same sizes) read in their boat's order, never in the order the
    // queue happened to build them.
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
  /** The course this session teaches, or null for a fun dive — the site mark reads it. */
  courseTitle: string | null;
  boatName: string | null;
  priceCents: number | null;
  /** The stated seats. */
  capacity: number;
  /** The seats on sale under the boat's certificate (`sellableSeats`); open seats count against it. */
  sellableCapacity: number;
  /** A practice departure (ADR 20261012-rehearsal-departures); the card says so. */
  rehearsal: boolean;
  booked: number;
  boarded: number;
  blocked: number;
  crew: readonly { fullName: string; staffPhotoPath?: string | null }[];
  /**
   * The crew half of the departure checkpoint — the one safety fact the card
   * still carries itself. A blocked diver already aboard is a `blocked_aboard` row in Needs you,
   * where their fix is.
   */
  crewAccountedFor: boolean;
  crewReason: CrewIncompleteReason | null;
  /**
   * The crew's own word for where this boat is, and when they said it (ADR
   * 20260904-reef-all-the-way-down, Budget rule 4), read through
   * `boatStageOf` so the card's chip is the header's and the manifest's word.
   * Null on a departure whose crew has tapped nothing today, which renders
   * nothing — never "Unknown", and never a word the clock made up.
   */
  stage?: TripStageReading | null;
  /**
   * **What the divers aboard came for, as counts**. Empty on a departure nobody answered on, which
   * is the
   * ordinary state and renders nothing at all.
   *
   * A fact the station carries, not a queue row: it names nobody, there is
   * nothing to tap, and D23's boundary is that it suggests a conversation and
   * never a pairing. Nothing about ranking or `assembleDaySpine` reads it.
   */
  intents?: readonly DiveIntentCount[];
  /**
   * **Who to say hello to**: today's divers
   * who shared that this is their first trip with the shop, or that they are
   * back after a long gap. A line on the card, never a Needs you row: a
   * greeting has no done state, so a row for it was a job nobody could finish.
   * Empty, the card says nothing.
   */
  welcome?: readonly { name: string; cue: WelcomeCue }[];
};

/**
 * One station of the spine: a departure, and the work that hangs off it. The
 * departure's own fields are spread rather than nested — a station *is* the
 * departure, seen at the time it sails.
 */
export type DayStation = SpineDeparture & {
  /** The crew line, already flattened to names in roster order. */
  crewNames: string[];
  /** This departure's queue rows, severity-ordered. */
  rows: TodayAction[];
};

export type DaySpine = {
  /** Today's departures, clock order. Never re-ordered by the role lens. */
  stations: DayStation[];
  /**
   * Rows with no station to hang on: those bound to no departure, those about
   * a boat that is out past the spine's window (`SpineWork.outTripIds`), and
   * every open after-dive head count whose boat has no station, whatever its
   * phase or day. All of them rank in Needs you.
   */
  desk: TodayAction[];
  /** The collapsed Tomorrow disclosure's body and count. */
  tomorrow: { stations: DayStation[]; jobs: number };
  /** The rest of the horizon: a count, and the rows behind it, opened in place. */
  week: { jobs: number; rows: TodayAction[] };
  /** Handled help requests on today's departures, each reopenable. */
  handledHelp: readonly HandledHelpRequest[];
};

/**
 * **Clock order for departures, total**: start minute, then title,
 * then boat name (when the caller can name it), then id. Two boats at the same minute read by title before id because ids
 * are minted fresh by every seed, so an id tiebreak alone swaps them from one
 * run to the next. Every "which of these comes first" on Today — the spine's
 * stations, and which of two clashing departures says the clash — reads this
 * one order, so the row and the station it files under always agree.
 */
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

/**
 * The one collator every departure tiebreak reads, fixed to a locale so the
 * server and the spine agree whatever the runtime's default is.
 */
const CLOCK_COLLATOR = cachedCollator("en");

/** The clock minute a departure leaves in: "the 2:30 PM" is every boat inside it. */
const clockMinute = (at: Date): number => Math.floor(at.getTime() / 60_000);

/** What `assembleDaySpine` needs of one `getTodayWork` result. */
export type SpineWork = {
  departures: readonly SpineDeparture[];
  actions: readonly TodayAction[];
  /**
   * Departures that have started and are not home (`TodayWork.outTripIds`),
   * cancelled-after-boarding included. Every row about one of them that has no
   * station is today's work, not the week's: a blocked diver aboard or a crew
   * clash on a boat that sailed must not become a number behind a link to the
   * board. An after-dive head count that is still open
   * goes to Needs you whether or not its boat is listed here — a boat that is
   * already back, last night's included, is
   * {@link AFTER_DIVE_ROLL_CALL_KINDS}' case. Optional so a
   * hand-built spine in a test can leave it out.
   */
  outTripIds?: readonly string[];
  /** `TodayWork.handledHelp`; optional so a hand-built spine in a test can leave it out. */
  handledHelp?: readonly HandledHelpRequest[];
};

/**
 * The open after-dive head counts — somebody recorded not back, or somebody
 * who boarded with no result yet, diver or crew. A person may be in the water,
 * so with no live station to hang on they rank in Needs you whatever the
 * boat's phase or day, never in the week count. The dock-count
 * kinds (`roll_call_departure_open`, `roll_call_not_started`) are paperwork and
 * stay out: thirty days of them would bury the rows that matter.
 */
const AFTER_DIVE_ROLL_CALL_KINDS: ReadonlySet<TodayActionKind> = new Set([
  ROLL_CALL_GAP_KINDS.missing_diver,
  ROLL_CALL_GAP_KINDS.missing_crew,
  ROLL_CALL_GAP_KINDS.after_dive_uncounted,
  ROLL_CALL_GAP_KINDS.crew_uncounted,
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

/**
 * **Who is away this week, named on the week line**: the rostered crew the week's `crew_away` rows
 * name, each
 * counted once. Every other later-day row stays a count: the page is about
 * today.
 */
export function weekCrewAway(rows: readonly TodayAction[]): number {
  const people = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "crew_away" || !row.crewAway) continue;
    for (const person of row.crewAway.people) people.add(person.personId);
  }
  return people.size;
}

/** Every row the spine holds, wherever it filed. */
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

/** Who is reading the Needs you list, and what stands in it beside the jobs. */
export type NeedsYouLens = {
  /**
   * Trips the reader crews — passed only under the boat lens. Their rows lead
   * and every other row folds, except a danger row and a row about the
   * reader themself.
   */
  crewedTripIds?: readonly string[];
  readerPersonId?: string;
  /** The reader's own fresh form drafts; each is one row of the list. */
  drafts?: number;
  /** The desk's presence-derived payments row is showing. */
  paymentsRow?: boolean;
  /** The day's sentence's blocked figure (`daySummaryBlocked`). */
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
  // **One "Needs you" list** (ADR 20261001-logbook, decision 4): every job on
  // today's boats and at the desk, ranked together.
  const all = sortStationRows([
    ...spine.stations.flatMap((station) => station.rows),
    ...spine.desk,
  ]);
  // **A crew reader's lens**: for a captain or
  // divemaster who crews one of today's boats, the list leads with that boat's
  // rows and every other row folds into one line. A danger row about any boat
  // never folds: a diver unaccounted for is everyone's to see. Nor does a row
  // about the reader themself, such as their own credential coming due.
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
  // The sentence names a time, not a boat: every boat leaving at that minute
  // is "the 2:30 PM", so the count is theirs together and cannot change with
  // which of two same-minute boats sorted first.
  const nextTripIds = new Set(
    next
      ? spine.stations
          .filter((station) => clockMinute(station.startsAt) === clockMinute(next.startsAt))
          .map((station) => station.tripId)
      : [],
  );
  // The blank emergency reference counts too when it names that minute's boat:
  // it files under the desk, not the boat it would sail on.
  // Every other desk row is not about a boat.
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
  // Divers, not seats. A regular who dives every Saturday is one diver, and a
  // diver on two of today's boats is still one — so a person already counted
  // this season, today included, moves the count no further.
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

/** Every hundredth diver, which is the ADR's own number. */
const FACT_OF_SCALE_EVERY = 100;

/**
 * **Needs you, one heading per boat**. The list read
 * "3:00 PM · Two-Tank Reef" under each of seven rows; grouped, the boat is said
 * once and each row is its own sentence. Groups keep the ranked list's order:
 * a boat's group sits where its most pressing row stood, and the rows inside it
 * keep their rank. Rows bound to no departure follow every boat as the desk's
 * group (`departure: null`), whatever their rank, because they are not about a
 * boat leaving at a time.
 */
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
