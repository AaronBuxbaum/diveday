import type { AppDb } from "@/db/client";
import { listRunningPublicSeries } from "@/db/trips/trips";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import { listPublicStaffProfiles } from "@/features/public-site/public-staff-profiles";
import type { DiverTranslator } from "@/i18n/messages";
import { toShopCurrency } from "@/lib/money/money";
import { parseMonthKey } from "@/lib/time/calendar";
import { identityBand } from "./identity-band";
import { seriesHorizonLines, viewsBoardsEnd } from "./PromotedDateAsk";
import { readSchedulePage } from "./schedule-reads";
import { shelfCourseCards, weekLedgerRows } from "./schedule-rows";
import {
  aboveStatedLevelIds,
  type ScheduleQuery,
  type ScheduleView,
  scheduleDayWords,
  scheduleFiltersFor,
  scheduleMonthBounds,
  scheduleMonthRail,
  scheduleNextBoat,
  scheduleOffSeason,
  schedulePagerHrefs,
  scheduleRollingWindow,
  scheduleZoneLine,
} from "./schedule-view";

type Shop = NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;

/** Everything the schedule page draws, read in one wave and worked out for one reader. */
export type ScheduleBoard = Awaited<ReturnType<typeof readScheduleBoard>>;

/** The board's one wave: the page of departures and what hangs off them, beside the crew who said yes. */
async function readBoard(
  db: AppDb,
  shop: Shop,
  query: ScheduleQuery,
  {
    now,
    listMonthBounds,
  }: { now: Date; listMonthBounds: ReturnType<typeof scheduleMonthBounds> | null },
) {
  const { partySize, hasSpaceFilter, tripTypeFilter } = scheduleFiltersFor(query);
  const [page, staffProfiles] = await Promise.all([
    readSchedulePage(db, shop, {
      lens: query.lens,
      cursor: { after: query.after, before: query.before },
      now,
      listMonthBounds,
      hasSpaceFilter,
      partySize: query.partySize ? partySize : undefined,
      tripTypeFilter,
      limit: query.view === "month" ? 120 : undefined,
    }),
    listPublicStaffProfiles(db, shop.id),
  ]);
  return { ...page, staffProfiles };
}

export async function readScheduleBoard(
  db: AppDb,
  shop: Shop,
  query: ScheduleQuery,
  { now, locale, t }: { now: Date; locale: string; t: DiverTranslator },
) {
  const shopSlug = shop.slug;
  const tz = shop.timezone;
  const currency = toShopCurrency(shop.currency);
  const { month, after, before } = query;
  const { partySize, hasSpaceFilter, tripTypeFilter, canDiveFilter, hideAboveFilter } =
    scheduleFiltersFor(query);
  // When the diver has explicitly paged to a month on the rail, bound the trip list to that month —
  // the label above the list and the list itself must never disagree.
  const explicitMonth = parseMonthKey(month);
  const monthView = query.view === "month";
  const rolling = scheduleRollingWindow({ monthView, explicitMonth, now, tz, locale });
  const listMonthBounds =
    rolling?.bounds ?? (explicitMonth ? scheduleMonthBounds(explicitMonth, tz) : null);

  const reads = await readBoard(db, shop, query, { now, listMonthBounds });
  const { range, upcoming, cursors, requirementsByTrip, activeLens } = reads;
  const view: ScheduleView = {
    shopSlug,
    partySize: query.partySize ? partySize : undefined,
    month,
    hasSpaceFilter,
    tripTypeFilter,
    canDiveFilter,
    hideAboveFilter,
    activeLens,
    monthView,
  };
  // The widget shows a window, sliced below once the composed requirements are
  // known so hiding happens first and both surfaces read one list.
  const hasUpcoming = range.first !== null || upcoming.length > 0;

  const { quiet, quietLine } = scheduleOffSeason({
    now,
    range,
    reopensOn: shop.reopensOn,
    locale,
    tz,
    t,
  });

  const aboveStatedLevel = aboveStatedLevelIds(upcoming, requirementsByTrip, canDiveFilter);

  const visibleUpcoming = hideAboveFilter
    ? upcoming.filter((trip) => !aboveStatedLevel.has(trip.id))
    : upcoming;

  const { nextBoat, filteredView, skippedBoats, firstSkippedBoat } = scheduleNextBoat({
    visibleUpcoming: visibleUpcoming.filter((trip) => trip.startsAt.getTime() > now.getTime()),
    explicitMonth,
    after: after ?? before,
    hasSpaceFilter: hasSpaceFilter || Boolean(query.partySize),
    tripTypeFilter,
    hideAboveFilter,
    activeLens,
  });
  const { nextBoatFlat } = identityBand(quiet.quiet, !!nextBoat, shop);

  const { currentMonth, lastTripMonth, prevMonthKey, nextMonthKey } = scheduleMonthRail({
    range,
    explicitMonth,
    window: rolling?.window,
    now,
    tz,
  });

  // The board's last month says which runs keep going (`PromotedDateAsk`).
  const settled = explicitMonth !== null || !cursors.nextCursor;
  const atBoardsEnd = !quiet.quiet && viewsBoardsEnd(currentMonth, lastTripMonth, settled);
  const runningLines = atBoardsEnd
    ? seriesHorizonLines(t, locale, await listRunningPublicSeries(db, shop.id, now))
    : [];

  const { dayKeyOf, whenWord } = scheduleDayWords(now, locale, tz);

  const weekRows = weekLedgerRows({
    listedTrips: visibleUpcoming,
    facts: { now, shop, sightings: reads.recentSightings },
    partySize,
    lenses: reads.lenses,
    diveSitesByTrip: reads.diveSitesByTrip,
    requirementsByTrip,
    aboveStatedLevel,
    dayKeyOf,
    shopSlug,
    timezone: shop.timezone,
    currency,
    locale,
    t,
  });
  /** The one gate for the week's list; the pager row's margin below reads the same name. */
  const showsWeekLedger = hasUpcoming && visibleUpcoming.length > 0;
  const pager = schedulePagerHrefs({ view, ...cursors });

  const shelfCourses = shelfCourseCards({
    activeCourses: reads.activeCourses,
    shelfNextStarts: reads.shelfNextStarts,
    shop,
    shopSlug,
    currency,
    locale,
    t,
  });

  const zoneLine = hasUpcoming
    ? scheduleZoneLine(t, shop.name, upcoming[0]?.startsAt ?? range.first, locale, tz)
    : null;
  return {
    ...reads,
    currentMonth,
    explicitMonth,
    filteredView,
    firstSkippedBoat,
    hasUpcoming,
    nextBoat,
    nextBoatFlat,
    pager,
    partySize,
    quiet,
    quietLine,
    rolling,
    runningLines,
    shelfCourses,
    showsWeekLedger,
    skippedBoats,
    view,
    visibleUpcoming,
    weekRows,
    zoneLine,
    dayKeyOf,
    whenWord,
    prevMonthKey,
    nextMonthKey,
    currency,
  };
}
