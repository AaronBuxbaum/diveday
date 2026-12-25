import type { listOpenDateInterestsForDates } from "@/db/bookings/interest-dates";
import type { weekBoard } from "@/db/trips/trips";
import type { OpenRollCall } from "@/features/boarding/roll-call-gaps";
import { maxConcurrentTrips, overlappingBoatIds } from "@/features/crew-and-boats/boats";
import type { LastYearWeek, WeekConflicts, WeekCrew } from "@/features/trips/schedule-board-page";
// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
import { awayDatesText } from "@/i18n/away-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { addDepartureHref, groupDateRequests } from "@/lib/bookings/date-requests";
import type { AvailabilityBlock } from "@/lib/crew-and-boats/crew-requests";
import {
  shiftWeek,
  weekDates,
  weekEntryMeta,
  weekIsWhollyUnpriced,
  weekStartOf,
} from "@/lib/crew-and-boats/week-board";
import type { ShopCurrency } from "@/lib/money/money";
import type { DiveMode } from "@/lib/sites/diver-planning";
import { calendarDateInTimezone, calendarDateToUtcMidnight } from "@/lib/time/calendar-date";
import {
  formatCalendarDateRange,
  formatDayParts,
  formatMoneyScanned,
  formatShortDate,
  formatTime,
  formatTimeRange,
  joinFacts,
} from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { toTimeInputValue, utcToWallTime } from "@/lib/time/zoned";
import {
  type HullHeldSpan,
  type ServiceWindow,
  serviceWindowCovers,
} from "@/lib/trips/service-window";
import { weekSeatTally } from "@/lib/trips/week-seats";
import type { BuilderWeek, WeekEntry, WeekSpan } from "./WeekBoard";

/**
 * **"More departures than boats", for one day.** One function because both compositions ask it: the
 * stream asks it of a cursor page's day, the week asks it of a column, and the answer is the
 * board's whole question — a grid that drew seven days and never said a hull was booked twice would
 * be the quietest place in the app to notice it.
 */
export function boatWarningFor(
  {
    hasBoatDiving,
    boatCount,
    boatMap,
    locale,
    st,
  }: {
    hasBoatDiving: boolean;
    /** How many live hulls the shop runs. */
    boatCount: number;
    /** Every hull the shop has ever had, by id, for its name. */
    boatMap: Map<string, string>;
    locale: string;
    st: StaffTranslator;
  },
  dayTrips: ReadonlyArray<{
    startsAt: Date;
    endsAt: Date;
    diveMode?: DiveMode | null;
    boatId?: string | null;
  }>,
): string | null {
  if (!hasBoatDiving || boatCount === 0) return null;
  const boatTrips = dayTrips.filter((t) => (t.diveMode ?? "boat") === "boat");
  // **The per-hull question first, because it names the boat.** Counting simultaneous departures
  // against the fleet size cannot see two of them on the *same* vessel: two hulls owned, peak of
  // two, nothing said, one boat in two places.
  const names = overlappingBoatIds(boatTrips)
    .map((boatId) => boatMap.get(boatId))
    .filter((name): name is string => Boolean(name));
  // The name is the actionable part — "Reef Runner is on two departures"
  // tells a shop which card to open; a count does not.
  if (names.length > 0) {
    return st("boats.doubleBookedWarning", {
      boats: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(names),
    });
  }
  // The fleet-size answer stays: it is the only one available for a
  // departure with no hull assigned, which is most of them.
  const peakConcurrent = maxConcurrentTrips(boatTrips);
  if (peakConcurrent > boatCount) {
    return st("boats.concurrencyWarning", {
      tripCount: peakConcurrent,
      boatCount,
    });
  }
  return null;
}

/**
 * **A hull in the yard, a site closed, on one day**. The builder refuses a new departure on a hull
 * in the yard; this is the board saying so about a departure already planned, and about one going
 * to a site the shop has closed.
 */
export function closureWarningFor(
  {
    yardWindows,
    boatMap,
    locale,
    st,
  }: {
    /** Each live hull's out-of-service window, by id. */
    yardWindows: ReadonlyMap<string, ServiceWindow>;
    boatMap: Map<string, string>;
    locale: string;
    st: StaffTranslator;
  },
  dayIso: string,
  dayTrips: ReadonlyArray<{
    diveSiteName?: string | null;
    diveSiteClosure?: ServiceWindow | null;
  }>,
  /** Every hull the week's departures hold, with the days (`weekBoard`'s `held`). */
  held: ReadonlyArray<{ boatId: string; spans: readonly HullHeldSpan[] }>,
): string | null {
  const list = cachedListFormat(locale, { style: "long", type: "conjunction" });
  const boats = new Set<string>();
  const sites = new Set<string>();
  for (const hold of held) {
    const name = boatMap.get(hold.boatId);
    const heldToday = hold.spans.some((span) => span.from <= dayIso && dayIso <= span.until);
    if (name && heldToday && serviceWindowCovers(yardWindows.get(hold.boatId) ?? null, dayIso)) {
      boats.add(name);
    }
  }
  for (const trip of dayTrips) {
    if (trip.diveSiteName && serviceWindowCovers(trip.diveSiteClosure ?? null, dayIso)) {
      sites.add(trip.diveSiteName);
    }
  }
  const lines = [
    boats.size > 0
      ? st("boats.outOfServiceWarning", { boats: list.format([...boats]), count: boats.size })
      : null,
    sites.size > 0
      ? st("schedule.week.siteClosedWarning", { sites: list.format([...sites]), count: sites.size })
      : null,
  ].filter((line): line is string => line !== null);
  return lines.length > 0 ? lines.join(" ") : null;
}

type WeekViewInput = {
  shopSlug: string;
  weekStartIso: string;
  todayIso: string;
  range: { first: Date | null };
  weekRows: Awaited<ReturnType<typeof weekBoard>>;
  weekAsks: Awaited<ReturnType<typeof listOpenDateInterestsForDates>>;
  openRollCalls: readonly Pick<OpenRollCall, "tripId" | "dayNumber" | "diveNumber" | "uncounted">[];
  /** Dock observations and double bookings per departure. */
  weekConflicts?: WeekConflicts;
  crewByTrip: WeekCrew;
  boatMap: Map<string, string>;
  /** Each live hull's out-of-service window, by id. */
  yardWindows?: ReadonlyMap<string, ServiceWindow>;
  shop: { hasBoatDiving: boolean; crewScheduleEnabled: boolean };
  boatCount: number;
  hasUpcoming: boolean;
  currency: ShopCurrency;
  locale: string;
  tz: string;
  st: StaffTranslator;
  /** The same week a year before. */
  lastYear?: LastYearWeek;
};

type RollCallGaps = Map<string, { diveNumber: number; uncounted: number }>;

type WeekReading = Omit<WeekViewInput, "weekConflicts" | "yardWindows"> &
  Required<Pick<WeekViewInput, "weekConflicts" | "yardWindows">> & {
    rollCalls: RollCallGaps;
    allUnpriced: boolean;
  };

/**
 * **Scanned, not ledgered**: a price read down a column of seven is a figure to compare, not a
 * line to reconcile, so "$95" rather than "$95.00", in the narrowest column the app has.
 */
function weekMoney(cents: number | null, { currency, locale }: WeekReading) {
  return cents === null ? null : formatMoneyScanned(cents, currency, locale);
}

// Every departure that came home with its head count still open, whatever page the *stream* is on.
function rollCallGaps(openRollCalls: WeekViewInput["openRollCalls"]): RollCallGaps {
  const rollCalls = new Map<string, { diveNumber: number; uncounted: number }>();
  const badgeDay = new Map<string, number>();
  for (const open of openRollCalls) {
    const day = open.dayNumber;
    if ((badgeDay.get(open.tripId) ?? day) !== day) continue;
    badgeDay.set(open.tripId, day);
    rollCalls.set(open.tripId, { diveNumber: open.diveNumber, uncounted: open.uncounted });
  }
  return rollCalls;
}

function weekEntry(
  entry: WeekReading["weekRows"]["days"][string][number],
  iso: string,
  dayLabel: string,
  week: WeekReading,
): WeekEntry {
  const { boatMap, crewByTrip, weekConflicts, shop, locale, tz, st, rollCalls, allUnpriced } = week;
  const timeRange = formatTimeRange(entry.startsAt, entry.endsAt, locale, tz);
  const price = weekMoney(entry.priceCents, week);
  const seats = st("schedule.week.seats", {
    booked: entry.booked,
    capacity: entry.capacity,
  });
  return {
    tripId: entry.tripId,
    dateIso: iso,
    startTime: toTimeInputValue(utcToWallTime(entry.startsAt, tz)),
    title: entry.title,
    time: formatTime(entry.startsAt, locale, tz),
    // **The site leads, because it is what differs.** Every title in a column shares its prefix
    // — "Dawn Two-Tank — …", "Morning Two-Tank — …" — and a 150px column clips exactly the half
    // that distinguishes one from the next, so the site is stated here where it survives and
    // the title is clamped to a single line above it.
    meta: weekEntryMeta({
      status: entry.status,
      sailedLabel: st("schedule.week.sailed"),
      siteName: entry.diveSiteName,
      // **Which hull, or why there isn't one**: a scheduling surface may not quietly stop
      // saying what a departure is on. History, not the live fleet — a departure that sailed on
      // a hull the shop has since deleted still says which one (ADR
      // 20260820-every-delete-is-soft).
      vessel:
        entry.diveMode === "shore"
          ? st("boats.modeShore")
          : entry.diveMode === "pool"
            ? st("boats.modePool")
            : entry.boatId
              ? (boatMap.get(entry.boatId) ?? null)
              : null,
      price,
    }),
    seatsLabel: seats,
    // **Who is crewing it**, in the shop's own lead-first order. The row decides nothing with
    // this — `WeekBoard` votes on the week's habit and prints only the departures that differ
    // (`src/lib/crew-and-boats/usual-crew.ts`).
    crew: shop.crewScheduleEnabled
      ? (crewByTrip.get(entry.tripId) ?? []).map((member) => member.name)
      : null,
    crewAway: crewAwayLine(crewByTrip.get(entry.tripId), st, locale),
    // The two numbers the bar is a picture of.
    seats: { booked: entry.booked, capacity: entry.capacity },
    rollCallOpen: rollCalls.get(entry.tripId) ?? null,
    conflicts: weekConflicts.get(entry.tripId) ?? null,
    // Single-day by construction: `weekBoard` returns a multi-day course as a span, never as a
    // day entry, so an entry's move panel never has a block of days to warn about.
    dayCount: 1,
    status: entry.status,
    // A rehearsal is unpriced by design and says so instead.
    unpriced: entry.priceCents === null && !entry.isRehearsal && !allUnpriced,
    rehearsal: entry.isRehearsal,
    // The same shape the stream's controls use, so "Move X, Mon Jul 20 7:00 AM – 11:00 AM"
    // names one departure whichever composition a staffer is reading.
    ref: `${entry.title}, ${dayLabel} ${timeRange}`,
  };
}

function weekDay(iso: string, week: WeekReading): BuilderWeek["days"][number] {
  const { weekRows, yardWindows, boatMap, shop, boatCount, todayIso, locale, st } = week;
  // A calendar date has no instant in it, so it is formatted through a
  // UTC-midnight reference rather than converted from the shop's zone —
  // which would only risk shifting a column onto the wrong day.
  const dayInstant = calendarDateToUtcMidnight(iso);
  const parts = formatDayParts(dayInstant, locale, "UTC");
  const label = formatShortDate(dayInstant, locale, "UTC");
  const entries = (weekRows.days[iso] ?? []).map((entry) => weekEntry(entry, iso, label, week));
  return {
    dateIso: iso,
    weekday: parts.weekday,
    dayNumber: parts.day,
    label,
    isToday: iso === todayIso,
    isPast: iso < todayIso,
    // The board's whole question, asked of a column: more departures than hulls, or one hull in
    // two places.
    boatWarning:
      [
        boatWarningFor(
          { hasBoatDiving: shop.hasBoatDiving, boatCount, boatMap, locale, st },
          weekRows.days[iso] ?? [],
        ),
        closureWarningFor(
          { yardWindows, boatMap, locale, st },
          iso,
          weekRows.days[iso] ?? [],
          weekRows.held,
        ),
      ]
        .filter((line): line is string => line !== null)
        .join(" ") || null,
    entries,
  };
}

function weekSpans(weekDayIsos: readonly string[], week: WeekReading): WeekSpan[] {
  const { weekRows, weekStartIso, crewByTrip, weekConflicts, locale, tz, st } = week;
  const { rollCalls, allUnpriced } = week;
  const lastWeekDayIso = weekDayIsos.at(-1) ?? weekStartIso;
  return weekRows.spans.flatMap((span) => {
    // A course that started before this week, or runs past it, is clamped to
    // the columns there are — it is the same object read from either week.
    const first = span.firstDay < weekStartIso ? 0 : weekDayIsos.indexOf(span.firstDay);
    const last = span.lastDay > lastWeekDayIso ? 6 : weekDayIsos.indexOf(span.lastDay);
    if (first < 0 || last < 0 || last < first) return [];
    return [
      {
        tripId: span.tripId,
        title: span.title,
        // `joinFacts`, as a boat's meta is (`weekEntryMeta`): no wrapped line
        // of it starts with "·".
        meta: joinFacts([weekMoney(span.priceCents, week), span.instructorName]),
        seatsLabel: st("schedule.week.seats", { booked: span.booked, capacity: span.capacity }),
        // The course's own first day and departure time, not the column the bar happens to start
        // in: a run that began before this week still moves from where it really starts.
        seats: { booked: span.booked, capacity: span.capacity },
        runsLabel: st("schedule.week.runsDays", { days: span.dayCount }),
        time: formatTime(span.startsAt, locale, tz),
        dateIso: span.firstDay,
        startTime: toTimeInputValue(utcToWallTime(span.startsAt, tz)),
        dayCount: span.dayCount,
        status: span.status,
        unpriced: span.priceCents === null && !allUnpriced,
        // A rehearsal is a single departure, never a multi-day span.
        rehearsal: false,
        rollCallOpen: rollCalls.get(span.tripId) ?? null,
        conflicts: weekConflicts.get(span.tripId) ?? null,
        crewAway: crewAwayLine(crewByTrip.get(span.tripId), st, locale),
        ref: `${span.title}, ${formatCalendarDateRange(span.firstDay, span.lastDay, locale)}`,
        startColumn: first + 1,
      },
    ];
  });
}

// **The days somebody asked for, against the days as they stand.**
function weekAsked(
  weekDayIsos: readonly string[],
  { shopSlug, weekAsks, locale, st }: WeekReading,
): BuilderWeek["asked"] {
  const { groups: weekAskGroups } = groupDateRequests(weekAsks, (row) => row);
  return weekAskGroups
    .filter((group) => weekDayIsos.includes(group.date))
    .map((group) => {
      const rows = group.entries.map((entry) => entry.request);
      // An interest who did not say how many is one person, not none.
      const people = rows.reduce((total, row) => total + Math.max(1, row.partySize ?? 1), 0);
      // The reader's own list grammar, not a hard-coded comma: "A, B and C" is
      // English's, and `es-ES` writes it differently.
      const named = rows.map((row) => row.name).filter((name): name is string => Boolean(name));
      const shown = named.slice(0, 2);
      const others = named.length - shown.length;
      // **The overflow is an item in the list, not a clause after it.** `Intl.ListFormat` already
      // puts the conjunction between the last two, so appending "and {n} others" to its output
      // would say "and" twice — "Tomás Ferreira and Priya Sharma and 2 others".
      const names = cachedListFormat(locale, { style: "long", type: "conjunction" }).format(
        others > 0 ? [...shown, st("schedule.week.askedOthers", { others })] : shown,
      );
      return {
        dateIso: group.date,
        lead: st("schedule.week.askedLead", {
          date: formatShortDate(calendarDateToUtcMidnight(group.date), locale, "UTC"),
          people,
        }),
        who: names,
        href: addDepartureHref(
          shopSlug,
          group.date,
          rows.map((row) => row.id),
        ),
      };
    });
}

/**
 * **The week, for `xl` and up** (ADR 20260827-clearwater-surface-language, decision 5): seven
 * columns of departures, the multi-day spans across them, the days somebody asked for, and the
 * week's pager.
 */
export function boardWeekView({
  weekConflicts = new Map(),
  yardWindows = new Map(),
  ...input
}: WeekViewInput): BuilderWeek | null {
  const { shopSlug, weekStartIso, todayIso, range, weekRows, hasUpcoming, lastYear } = input;
  const { locale, tz, st } = input;
  const boardPath = `/shop/${shopSlug}/schedule/board`;
  const weekDayIsos = weekDates(weekStartIso);
  const lastWeekDayIso = weekDayIsos.at(-1) ?? weekStartIso;
  // The same "say a shared fact once" gate the stream's price banner uses: a whole week with no
  // price anywhere is one condition, not seven warnings.
  const allUnpriced = weekIsWhollyUnpriced(weekRows);
  const rollCalls = rollCallGaps(input.openRollCalls);
  const week = { ...input, weekConflicts, yardWindows, rollCalls, allUnpriced };
  const weekViewDays = weekDayIsos.map((iso) => weekDay(iso, week));
  const weekViewSpans = weekSpans(weekDayIsos, week);
  const asked = weekAsked(weekDayIsos, week);
  // **A visible week with nothing in it is a dead end without this.** The grid renders whenever the
  // *board* has something upcoming, which is not the same as this week having it: a shop whose next
  // departure is ten days out lands on seven blank columns, and the stream that would have listed
  // them is `display:none` at this width.
  const weekIsEmpty =
    weekViewSpans.length === 0 && weekViewDays.every((day) => day.entries.length === 0);
  const weekNextDeparture =
    weekIsEmpty && range.first
      ? {
          label: st("schedule.week.nothingThisWeek", {
            date: formatShortDate(range.first, locale, tz),
          }),
          href: `${boardPath}?week=${calendarDateInTimezone(range.first, tz)}`,
        }
      : null;
  // Null while the board has nothing upcoming at all: the terminal empty state is the whole page at
  // every width, and seven empty columns beneath it would be the same nothing said twice.
  return hasUpcoming
    ? {
        ariaLabel: st("schedule.week.ariaLabel"),
        rangeLabel: formatCalendarDateRange(weekStartIso, lastWeekDayIso, locale),
        previousHref: `${boardPath}?week=${shiftWeek(weekStartIso, -1)}`,
        nextHref: `${boardPath}?week=${shiftWeek(weekStartIso, 1)}`,
        thisWeekHref: weekStartIso === weekStartOf(todayIso) ? null : boardPath,
        allUnpriced,
        // **Counted from the drawn rows, not from the query.** A span replaces the day cells it
        // covers rather than joining them, so summing these two lists is summing exactly what a
        // reader can see — and a course cannot be counted twice by a tally reading the same rows
        // the week does.
        seatTally: st("schedule.week.seatTally", {
          ...weekSeatTally([
            ...weekViewDays.flatMap((day) => day.entries.map((entry) => entry.seats)),
            ...weekViewSpans.map((span) => span.seats),
          ]),
        }),
        // **Last year beside this year**: quiet until the shop sailed that week a year ago.
        lastYearTally:
          lastYear && lastYear.total > 0
            ? st("schedule.week.lastYearTally", { taken: lastYear.taken, total: lastYear.total })
            : null,
        // An empty week still to come, where last year had boats, offers them back in one act.
        copyLastYear:
          weekIsEmpty &&
          lastYear &&
          lastYear.departures > 0 &&
          shiftWeek(weekStartIso, 1) > todayIso
            ? {
                line: st("schedule.week.lastYearLine", { count: lastYear.departures }),
                label: st("schedule.week.lastYearCopy"),
                pending: st("schedule.week.lastYearCopying"),
                weekStart: weekStartIso,
              }
            : null,
        nextDeparture: weekNextDeparture,
        days: weekViewDays,
        spans: weekViewSpans,
        asked,
        askedCount: st("schedule.week.askedDays", { days: asked.length }),
      }
    : null;
}

/**
 * **"Marcus Webb away Sat, Oct 17 – Sun, Oct 18"**: the rostered people who said they are away on a
 * day this departure meets, each with those days.
 */
function crewAwayLine(
  members: readonly { name: string; away: readonly AvailabilityBlock[] }[] | undefined,
  st: StaffTranslator,
  locale: string,
): string | null {
  const away = (members ?? []).filter((member) => member.away.length > 0);
  if (away.length === 0) return null;
  return away
    .map((member) =>
      st("schedule.week.crewAway", {
        name: member.name,
        dates: awayDatesText(member.away, locale),
      }),
    )
    .join(" · ");
}
