import type { listedDepartureSummaries } from "@/app/s/[shopSlug]/_components/schedule-reads";
import type { pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import { offSeason } from "@/features/trips/off-season";
import type { DiverTranslator } from "@/i18n/messages";
import { DIVER_CERTIFICATION_LEVEL_KEYS } from "@/i18n/readiness-labels";
import { timeZoneLabel } from "@/i18n/timezone-labels";
import { certificationRank } from "@/lib/boarding/readiness";
import { DECLARABLE_CERTIFICATION_LEVELS } from "@/lib/certifications/dive-declaration";
import { publicSchedulePath, publicTripPath } from "@/lib/public-site/public-routes";
import { addMonths, type MonthRef, monthKey } from "@/lib/time/calendar";
import { type CalendarDate, shiftCalendarDate } from "@/lib/time/calendar-date";
import { formatRelativeDay, formatShortDate } from "@/lib/time/format";
import { toDateInputValue, utcToWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { capacityLabel, nextBookableDeparture, schedulePartySize } from "@/lib/trips/trips";
import { currentWeekWindow, type MonthWindow, weekStartsOnFor } from "./month-grid";
import { offSeasonLine } from "./OffSeasonPanel";

/** A level a diver can say they hold in the schedule's filter row. */
type DeclarableLevel = (typeof DECLARABLE_CERTIFICATION_LEVELS)[number];
/** One keyset page of the schedule's departures. */
export type UpcomingTrips = Awaited<ReturnType<typeof pagedUpcomingTripsWithCounts>>["trips"];
/** What each listed departure asks of anybody, by trip id. */
export type RequirementsByTrip = Awaited<ReturnType<typeof listedDepartureSummaries>>[1];

/** Shop-local month boundaries, in UTC, for a given calendar month. */
export function scheduleMonthBounds(ref: MonthRef, tz: string) {
  const monthStart = wallTimeToUtc(
    { year: ref.year, month: ref.month, day: 1, hour: 0, minute: 0 },
    tz,
  );
  const nextRef = addMonths(ref, 1);
  const monthEnd = wallTimeToUtc(
    { year: nextRef.year, month: nextRef.month, day: 1, hour: 0, minute: 0 },
    tz,
  );
  return { monthStart, monthEnd };
}

/**
 * **The month view's window** (#4934). `?view=month` with no month starts on the week holding
 * today in the shop's zone and runs five weeks forward, so a diver never opens three rows of
 * past days. A chosen month (`?month=`) is the whole calendar month as before. The list under
 * the grid reads the same bounds, so the two never disagree.
 */
export function scheduleRollingWindow({
  monthView,
  explicitMonth,
  now,
  tz,
  locale,
}: {
  monthView: boolean;
  explicitMonth: MonthRef | null;
  now: Date;
  tz: string;
  locale: string;
}) {
  if (!monthView || explicitMonth) return null;
  const window = currentWeekWindow(
    toDateInputValue(utcToWallTime(now, tz)),
    weekStartsOnFor(locale),
  );
  const at = (day: string) => {
    const [year, month, date] = day.split("-").map(Number);
    return wallTimeToUtc({ year, month, day: date, hour: 0, minute: 0 }, tz);
  };
  return {
    window,
    bounds: {
      monthStart: at(window.start),
      monthEnd: at(shiftCalendarDate(window.start, window.weeks * 7)),
    },
  };
}

/** Include today's departed trips without consuming the embed's upcoming window. */
export function scheduleEmbedWindow(
  trips: UpcomingTrips,
  now: Date,
  upcomingLimit: number,
): UpcomingTrips {
  const departed = trips.filter((trip) => trip.startsAt.getTime() <= now.getTime());
  const upcoming = trips.filter((trip) => trip.startsAt.getTime() > now.getTime());
  return [...departed, ...upcoming.slice(0, upcomingLimit)];
}

/** The view a diver has built: what every link that re-renders the schedule carries forward. */
export type ScheduleView = {
  shopSlug: string;
  partySize?: number;
  month: string | undefined;
  hasSpaceFilter: boolean;
  tripTypeFilter: "fun_dive" | "course" | undefined;
  canDiveFilter: DeclarableLevel | undefined;
  hideAboveFilter: boolean;
  /** The *resolved* lens, or null when the URL named none or a word since deleted. */
  activeLens: { slug: string } | null;
  /** `?view=month`: the day strip swapped for the month calendar. */
  monthView?: boolean;
};

/**
 * The view a diver has built — month, embed mode, the lens, and every list filter — must survive
 * every link that re-renders this page. A pager or month arrow that drops `hasSpace` quietly
 * hands back the full unfiltered list with the checkbox reset, with nothing saying why.
 */
export function scheduleViewLinks(view: ScheduleView) {
  const {
    shopSlug,
    month,
    hasSpaceFilter,
    tripTypeFilter,
    canDiveFilter,
    hideAboveFilter,
    activeLens,
  } = view;
  const withViewParams = (params: URLSearchParams) => {
    if (view.partySize !== undefined) params.set("partySize", String(view.partySize));
    if (month) params.set("month", month);
    if (view.monthView) params.set("view", "month");
    if (hasSpaceFilter) params.set("hasSpace", "1");
    if (tripTypeFilter) params.set("tripType", tripTypeFilter);
    if (canDiveFilter) params.set("canDive", canDiveFilter);
    if (hideAboveFilter) params.set("hideAbove", "1");
    // The *resolved* lens, never the raw parameter: carrying `?lens=nope`
    // forward would leave every pager link claiming a view the rail says is
    // not current.
    if (activeLens) params.set("lens", activeLens.slug);
    return params;
  };
  /** Month rail links replace the current month. */
  const monthHref = (monthKey: string) => {
    const params = withViewParams(new URLSearchParams());
    params.set("month", monthKey);
    return `${publicSchedulePath(shopSlug)}?${params.toString()}`;
  };
  /**
   * A chip's destination: the current view with the lens swapped, and the
   * cursor dropped. `after`/`before` describe a position in a *different* list,
   * so carrying them across a lens change would open the narrowed board
   * somewhere in its middle.
   */
  const lensHref = (slug: string | null) => {
    const params = withViewParams(new URLSearchParams());
    params.delete("lens");
    if (slug) params.set("lens", slug);
    const query = params.toString();
    return `${publicSchedulePath(shopSlug)}${query ? `?${query}` : ""}`;
  };
  /** The calendar button's two destinations: the month view (of a chosen month, else of this week on), and back to the list. */
  const viewHref = (toMonthView: boolean, monthKey: string | null) => {
    const params = withViewParams(new URLSearchParams());
    params.delete("view");
    params.delete("month");
    if (toMonthView) {
      params.set("view", "month");
      if (monthKey) params.set("month", monthKey);
    } else if (month) {
      params.set("month", month);
    }
    return `${publicSchedulePath(shopSlug)}?${params.toString()}`;
  };
  return { withViewParams, monthHref, lensHref, viewHref };
}

/**
 * Which departures ask for more than the reader said they hold.
 *
 * The **ladder only**: `minimumCertificationLevel`, compared with
 * `certificationRank`. Specialties and nitrox are deliberately outside it —
 * asking in a filter row whether someone holds a Deep card is a form, not a
 * filter, and the level is the question a diver answers without thinking.
 * A course session is outside it too, for the same reason its requirement is
 * not rendered on the card: a course exists to create the certification, so
 * barring its own students from it reads as nonsense.
 */
export function aboveStatedLevelIds(
  upcoming: UpcomingTrips,
  requirementsByTrip: RequirementsByTrip,
  canDiveFilter: DeclarableLevel | undefined,
): Set<string> {
  return new Set(
    canDiveFilter
      ? upcoming
          .filter((trip) => {
            if (trip.course) return false;
            const required = requirementsByTrip.get(trip.id)?.minimumCertificationLevel;
            return Boolean(
              required && certificationRank(required) > certificationRank(canDiveFilter),
            );
          })
          .map((trip) => trip.id)
      : [],
  );
}

/**
 * The month rail: one row of "where am I / step a month" instead of the
 * full month grid this page used to open with. The grid duplicated every
 * departure already listed below it (once as an unreadable chip on a phone),
 * spent the whole first screen on empty cells, and stacked a second
 * navigation system on top of the list's own pager — a shop-operator's
 * month-planning view imposed on a diver who thinks in "this weekend."
 * What the grid actually did for a diver — jump the list to a month —
 * survives here as the same `?month=` links with the same accessible names.
 */
export function scheduleMonthRail({
  range,
  explicitMonth,
  window = null,
  now,
  tz,
}: {
  range: { first: Date | null; last: Date | null };
  explicitMonth: MonthRef | null;
  /** The month view's grid that starts on this week: the rail steps on from its last month. */
  window?: MonthWindow | null;
  now: Date;
  tz: string;
}) {
  const ordinal = (ref: MonthRef) => ref.year * 12 + (ref.month - 1);
  const monthOf = (date: Date): MonthRef => {
    const wall = utcToWallTime(date, tz);
    return { year: wall.year, month: wall.month };
  };
  const todayWall = utcToWallTime(now, tz);
  const firstTripMonth = range.first ? monthOf(range.first) : null;
  const lastTripMonth = range.last ? monthOf(range.last) : null;
  const currentMonth: MonthRef = explicitMonth ??
    firstTripMonth ?? { year: todayWall.year, month: todayWall.month };
  const prev = addMonths(currentMonth, -1);
  const next = addMonths(window?.last ?? currentMonth, 1);
  const prevMonthKey =
    !window && firstTripMonth && ordinal(prev) >= ordinal(firstTripMonth) ? monthKey(prev) : null;
  const nextMonthKey =
    lastTripMonth && ordinal(next) <= ordinal(lastTripMonth) ? monthKey(next) : null;
  return { currentMonth, lastTripMonth, prevMonthKey, nextMonthKey };
}

/**
 * "Tomorrow · 7:00 AM" beats "Aug 28 · 7:00 AM" for the two days a diver is
 * most likely to be booking, and nothing else does: `Intl.RelativeTimeFormat`
 * renders anything further out as "in 5 days", which is worse than the date
 * it replaced. So the relative word covers today and tomorrow and the short
 * date covers the rest. Compared on the *shop-local calendar day*, never on a
 * millisecond difference — a 6 AM departure tomorrow is not "today" because
 * it is 14 hours away.
 */
export function scheduleDayWords(now: Date, locale: string, tz: string) {
  const dayKeyOf = (date: Date) => toDateInputValue(utcToWallTime(date, tz));
  const nowDayKey = dayKeyOf(now);
  // Calendar arithmetic, not 24 hours on: a clock-change day is 23 or 25 hours.
  const tomorrowDayKey = shiftCalendarDate(nowDayKey, 1);
  const whenWord = (date: Date) =>
    dayKeyOf(date) === nowDayKey || dayKeyOf(date) === tomorrowDayKey
      ? formatRelativeDay(date, now, locale, tz)
      : formatShortDate(date, locale, tz);
  return { dayKeyOf, whenWord };
}

/**
 * Seat state as one neutral count, or "Full" (visual review 2026-10-24, B19).
 * Two seats read as plainly as twelve: the amber "Only 2 seats left" chip sold
 * scarcity on a page whose job is to say what is on. The tone only says whether
 * the row is full, which quiets the row's ink.
 */
export function scheduleSeatState(t: DiverTranslator, trip: { capacity: number; booked: number }) {
  const label = capacityLabel(trip);
  if (label.kind === "full") return { text: t("fallback.full"), tone: "full" as const };
  return { text: t("fallback.spotsLeft", { count: label.remaining }), tone: "quiet" as const };
}

/** The filter row's words, in the vocabulary the booking form already asked them in. */
export function scheduleFilterCopy(t: DiverTranslator) {
  return {
    partySize: t("schedule.filters.partySize"),
    anyPartySize: t("schedule.filters.anyPartySize"),
    fewerPeople: t("party.fewerPeople"),
    morePeople: t("party.morePeople"),
    disclosure: t("schedule.filters.disclosure"),
    tripType: t("schedule.filters.tripType"),
    allTrips: t("schedule.filters.allTrips"),
    funDive: t("schedule.filters.funDive"),
    course: t("schedule.filters.course"),
    hasSpace: t("schedule.filters.hasSpace"),
    canDive: t("schedule.filters.canDive"),
    canDiveUnsaid: t("schedule.filters.canDiveUnsaid"),
    // Ladder order, and the same words the public booking form's own
    // certification select uses — the vocabulary a diver has already
    // been asked in is the one to ask them in again.
    canDiveLevels: DECLARABLE_CERTIFICATION_LEVELS.map((level) => ({
      value: level,
      label: t(DIVER_CERTIFICATION_LEVEL_KEYS[level]),
    })),
    hideAboveLevel: t("schedule.filters.hideAboveLevel"),
  };
}

/**
 * The pager row's three destinations under the week's list. Earlier and later
 * are keyset cursors in opposite directions (`?before=` the page's first
 * departure, `?after=` its last) and keep the whole view; "back to next" keeps
 * the filters and drops both the cursor and any month.
 */
export function schedulePagerHrefs({
  view,
  prevCursor,
  nextCursor,
}: {
  view: ScheduleView;
  prevCursor: string | null | undefined;
  nextCursor: string | null | undefined;
}): { earlier: string | null; later: string | null; backToNext: string } {
  const { shopSlug, hasSpaceFilter, tripTypeFilter, canDiveFilter, hideAboveFilter } = view;
  const { withViewParams } = scheduleViewLinks(view);
  const cursorHref = (key: "before" | "after", cursor: string | null | undefined) => {
    if (!cursor) return null;
    const params = new URLSearchParams();
    params.set(key, cursor);
    withViewParams(params);
    return `${publicSchedulePath(shopSlug)}?${params.toString()}`;
  };
  const earlier = cursorHref("before", prevCursor);
  const later = cursorHref("after", nextCursor);
  // The whole point of this link is "start from the shop's next
  // departure", so it keeps the filters but deliberately drops
  // both the cursor and any month bound.
  const params = new URLSearchParams();
  if (view.partySize !== undefined) params.set("partySize", String(view.partySize));
  if (hasSpaceFilter) params.set("hasSpace", "1");
  if (tripTypeFilter) params.set("tripType", tripTypeFilter);
  if (canDiveFilter) params.set("canDive", canDiveFilter);
  if (hideAboveFilter) params.set("hideAbove", "1");
  const query = params.toString();
  const backToNext = `${publicSchedulePath(shopSlug)}${query ? `?${query}` : ""}`;
  return { earlier, later, backToNext };
}

/**
 * **The off-season as a designed state** (N-45).
 *
 * Nothing public on the board for the next thirty days is a state the
 * storefront is now designed for rather than an empty list under "No trips
 * on the books yet" — see `src/features/trips/off-season.ts` for why the answer is
 * derived from a departure the shop scheduled, and never from a column
 * somebody has to remember to update.
 *
 * Never inside the frame. `embed/calendar` is a window onto the next few
 * departures on somebody else's website; a card about the shop's year, and
 * a composer under it, are both things the host page did not ask for, and
 * the widget already keeps its own terminal state below.
 */
export function scheduleOffSeason({
  now,
  range,
  reopensOn,
  locale,
  tz,
  t,
}: {
  now: Date;
  range: { first: Date | null };
  /** `shops.reopens_on`: the shop's own typed "back on the water" date. */
  reopensOn: CalendarDate | null;
  locale: string;
  tz: string;
  t: DiverTranslator;
}) {
  const quiet = offSeason({ now, firstDeparture: range.first, reopensOn, timeZone: tz });
  const quietLine = offSeasonLine(t, quiet, locale, tz);
  return { quiet, quietLine };
}

/**
 * The storefront's next-boat card, decided: which departure it pins, whether
 * the view it answers is narrowed, and how many full boats it stepped over.
 */
export function scheduleNextBoat({
  visibleUpcoming,
  explicitMonth,
  after,
  hasSpaceFilter,
  tripTypeFilter,
  hideAboveFilter,
  activeLens,
}: {
  visibleUpcoming: UpcomingTrips;
  explicitMonth: MonthRef | null;
  after: string | undefined;
  hasSpaceFilter: boolean;
  tripTypeFilter: "fun_dive" | "course" | undefined;
  hideAboveFilter: boolean;
  activeLens: { slug: string } | null;
}) {
  // **The next boat out** — the storefront's one card and one primary (ADR
  // 20260827-clearwater-surface-language, decision 8). The soonest departure
  // with room, and it keeps its own row in the week below: the card is a pin,
  // not a removal.
  //
  // Only on the default view, and only outside the frame. Once a diver has
  // paged the calendar to a month or stepped the cursor, `upcoming` is bounded
  // and its first bookable trip is no longer the shop's actual next departure —
  // a card claiming otherwise would be confidently wrong. The embed is a
  // *window* onto the schedule (issue #805): a card there would eat a third of
  // a 900px frame to restate the row directly beneath it.
  const nextBoat = explicitMonth || after ? null : nextBookableDeparture(visibleUpcoming);
  /**
   * **Whether the card is answering a narrowed question** (issue #1391).
   *
   * Under any of these four, `visibleUpcoming` is a subset of the board and the
   * card's boat is the next bookable one *in this view* — three are applied in
   * SQL by the reader's `hasSpace` / `tripType` / `lensId` arguments, the fourth
   * by the `hideAboveFilter` filter above. Unqualified, the eyebrow would claim
   * the shop's next boat while a lens hid an earlier one.
   *
   * `canDiveFilter` on its own is deliberately not in the set: without
   * `hideAbove` it dims and marks the over-level departures and removes none, so
   * the card still names the shop's actual next boat and "in this view" would be
   * a narrowing that did not happen. The empty state below reads the same flag
   * for its "no matches" title, because it is the same question — whether what
   * the reader is looking at is a slice of the board or the board.
   */
  const filteredView =
    hasSpaceFilter || Boolean(tripTypeFilter) || hideAboveFilter || Boolean(activeLens);
  /**
   * **How many boats the card stepped over to find a seat** (issue #1374, ADR
   * 20260904-reef-all-the-way-down).
   *
   * `nextBookableDeparture` has always skipped the full ones; until now the
   * eyebrow said "Next boat out" and the diver was left to work out why the
   * card and the week's first row disagreed. The card names them instead — and
   * says nothing at all when this boat *is* the shop's next departure, which is
   * the ordinary case.
   */
  const skippedBoats = nextBoat ? visibleUpcoming.indexOf(nextBoat) : 0;
  const firstSkippedBoat = skippedBoats > 0 ? visibleUpcoming[0] : null;
  return {
    nextBoat: nextBoatCardShows(nextBoat, visibleUpcoming) ? nextBoat : null,
    filteredView,
    skippedBoats,
    firstSkippedBoat,
  };
}

/**
 * **Whether the "Next boat with space" card earns its place** (visual review
 * 2026-10-24, B17): only when the boat it pins is not the list's first row.
 * When it is, the card repeated the row directly beneath it, same trip, time,
 * price, seats and Book button. It shows when the first row is full (the card
 * steps over it) or the next boat with space sails on a later day than the
 * list's first; both mean the boat is not `visibleUpcoming[0]`, the row the
 * day strip and the list start on.
 */
export function nextBoatCardShows(
  nextBoat: { id: string } | null,
  visibleUpcoming: readonly { id: string }[],
): boolean {
  if (!nextBoat) return false;
  const first = visibleUpcoming[0];
  return first !== undefined && first.id !== nextBoat.id;
}

/**
 * "All times below are local to …", zoned on the board's first departure, for
 * the screen's header and its sheet alike; null with nothing on the board.
 */
export function scheduleZoneLine(
  t: DiverTranslator,
  shopName: string,
  anchor: Date | null | undefined,
  locale: string,
  tz: string,
): string | null {
  return anchor
    ? t("schedule.timesInZone", { shop: shopName, zone: timeZoneLabel(anchor, locale, tz) })
    : null;
}

export type ScheduleQuery = {
  recoveryActivity?: string;
  month?: string;
  view?: string;
  after?: string;
  before?: string;
  hasSpace?: string;
  tripType?: string;
  canDive?: string;
  hideAbove?: string;
  lens?: string;
  partySize?: string | string[];
};

type ResolvedScheduleFilters = Pick<
  ScheduleView,
  "hasSpaceFilter" | "tripTypeFilter" | "canDiveFilter" | "hideAboveFilter"
> & { partySize: number };

/** Read preferences once; none changes admission or reserves a place. */
export function scheduleFiltersFor(query: ScheduleQuery): ResolvedScheduleFilters {
  const canDiveFilter = DECLARABLE_CERTIFICATION_LEVELS.find((level) => level === query.canDive);
  return {
    partySize: schedulePartySize(query.partySize),
    hasSpaceFilter: query.hasSpace === "1",
    tripTypeFilter:
      query.tripType === "fun_dive" || query.tripType === "course" ? query.tripType : undefined,
    canDiveFilter,
    hideAboveFilter: Boolean(canDiveFilter) && query.hideAbove === "1",
  };
}

export function scheduleTripHref(shopSlug: string, tripId: string, partySize = 1) {
  const path = publicTripPath(shopSlug, tripId);
  return partySize > 1 ? `${path}?partySize=${partySize}` : path;
}
