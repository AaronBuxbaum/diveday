import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EmptyState } from "@/components/EmptyState";
import { ShopReviews } from "@/components/ShopReviews";
import { PAGE_TITLE_CLASS } from "@/components/ui/typography";
import { getDb } from "@/db/client";
import { listRunningPublicSeries } from "@/db/trips/trips";
import { connectionForRoute } from "@/features/platform/render-connection";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { listPublicStaffProfiles } from "@/features/public-site/public-staff-profiles";
import { requestTranslator } from "@/i18n/request";
import { publicAppUrl } from "@/lib/messages/notifications";
import { toShopCurrency } from "@/lib/money/money";
import { publicCoursesPath } from "@/lib/public-site/public-routes";
import { monthKey, monthLabel, parseMonthKey } from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";
import { formatTime } from "@/lib/time/format";
import { ClassroomRequest } from "./_components/ClassroomRequest";
import { identityBand, monthRailSides } from "./_components/identity-band";
import { MonthControls } from "./_components/MonthControls";
import { MoreWaysSection } from "./_components/MoreWaysSection";
import { NextBoatCard } from "./_components/NextBoatCard";
import { OffSeasonPanel } from "./_components/OffSeasonPanel";
import { PromotedDateAsk, seriesHorizonLines, viewsBoardsEnd } from "./_components/PromotedDateAsk";
import { ScheduleFilterBar } from "./_components/ScheduleFilterBar";
import { SchedulePagerRow } from "./_components/SchedulePagerRow";
import { SchedulePaperSheet, scheduleSheetEmpty } from "./_components/SchedulePaperSheet";
import { ScheduleReviewsSection } from "./_components/ScheduleReviewsSection";
import { ScheduleShelves } from "./_components/ScheduleShelves";
import { ShopfrontCounts } from "./_components/ShopfrontCounts";
import { ShopPick } from "./_components/ShopPick";
import { ShopWelcome } from "./_components/ShopWelcome";
import { readSchedulePage } from "./_components/schedule-reads";
import { seatPriceLabel, shelfCourseCards, weekLedgerRows } from "./_components/schedule-rows";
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
  scheduleSeatState,
  scheduleTripHref,
  scheduleViewLinks,
  scheduleZoneLine,
} from "./_components/schedule-view";
import { SECTION_GAP, SHOP_MAIN_CLASS } from "./_components/shop-main";
import { WeekLedger } from "./_components/WeekLedger";
// Request reads stream inside the loading boundary (ADR 20260804-instant-navigation).
export const instant = true;

export { scheduleMetadata as generateMetadata } from "./_components/schedule-metadata";

/**
 * The public, embeddable dive schedule and root of a shop's diver namespace.
 * The staff operations board lives at `/shop/[shopSlug]/schedule/board`.
 */
export default async function SchedulePage({
  params,
  searchParams,
}: {
  params: Promise<{ shopSlug: string }>;
  searchParams: Promise<ScheduleQuery>;
}) {
  await connectionForRoute("/s/[shopSlug]"); // live data — render per request, not at build
  const { shopSlug } = await params;
  const query = await searchParams;
  const { month, after, before, lens } = query;
  const { partySize, hasSpaceFilter, tripTypeFilter, canDiveFilter, hideAboveFilter } =
    scheduleFiltersFor(query);
  const db = await getDb();
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) {
    notFound();
  }

  // One keyset page keeps large schedules quick.
  const tz = shop.timezone;
  const { locale, t } = await requestTranslator(shop.defaultLocale);
  const currency = toShopCurrency(shop.currency);
  const now = nowDate();

  // When the diver has explicitly paged to a month on the rail, bound the trip list to that month —
  // the label above the list and the list itself must never disagree.
  const explicitMonth = parseMonthKey(month);
  const monthView = query.view === "month";
  const rolling = scheduleRollingWindow({ monthView, explicitMonth, now, tz, locale });
  const listMonthBounds =
    rolling?.bounds ?? (explicitMonth ? scheduleMonthBounds(explicitMonth, tz) : null);

  const [
    {
      lenses,
      activeLens,
      range,
      upcoming,
      cursors,
      reviewAggregate,
      activeCourses,
      boats,
      everHadDeparture,
      diveSitesByTrip,
      requirementsByTrip,
      shelfNextStarts,
      recentSightings,
    },
    staffProfiles,
  ] = await Promise.all([
    readSchedulePage(db, shop, {
      lens,
      cursor: { after, before },
      now,
      listMonthBounds,
      hasSpaceFilter,
      partySize: query.partySize ? partySize : undefined,
      tripTypeFilter,
      limit: monthView ? 120 : undefined,
    }),
    listPublicStaffProfiles(db, shop.id),
  ]);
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
  const { monthHref, lensHref, viewHref } = scheduleViewLinks(view);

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
    facts: { now, shop, sightings: recentSightings },
    partySize,
    lenses,
    diveSitesByTrip,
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
    activeCourses,
    shelfNextStarts,
    shop,
    shopSlug,
    currency,
    locale,
    t,
  });

  const shelfProps = {
    ...{ shop, shopSlug, locale, t, tz, courses: shelfCourses, aggregate: reviewAggregate },
    ...{ staffProfiles, boats, className: SECTION_GAP },
  };
  const leadsCourses = shop.storefrontLeads === "courses" && shelfCourses.length > 0;

  const zoneLine = hasUpcoming
    ? scheduleZoneLine(t, shop.name, upcoming[0]?.startsAt ?? range.first, locale, tz)
    : null;
  return (
    <main className={SHOP_MAIN_CLASS}>
      <ClassroomRequest shop={shop} query={query} locale={locale} />
      <SchedulePaperSheet
        shop={shop}
        shopSlug={shopSlug}
        rows={showsWeekLedger ? weekRows : []}
        view={{
          ...view,
          monthLabel: explicitMonth ? monthLabel(currentMonth, locale) : null,
          lensName: activeLens?.name ?? null,
        }}
        lead={quiet.quiet ? [t("schedule.offSeason.heading"), quietLine] : [zoneLine]}
        empty={scheduleSheetEmpty(t, filteredView, hasUpcoming)}
        locale={locale}
        t={t}
        now={now}
      />
      <ShopWelcome
        shop={shop}
        aggregate={reviewAggregate}
        newToDivingHref={shelfCourses.length > 0 ? publicCoursesPath(shopSlug) : null}
        seeScheduleHref={hasUpcoming ? "#schedule" : null}
        locale={locale}
        t={t}
        className="mb-10"
      />
      <ShopPick {...{ db, shop, shopSlug, partySize, locale, t }} className="mb-10" />
      {leadsCourses ? <ScheduleShelves {...shelfProps} only="courses" /> : null}
      <header>
        <h1 className={`font-brand-display ${PAGE_TITLE_CLASS}`}>{t("schedule.title")}</h1>
        {zoneLine ? <p className="mt-2 max-w-xl text-sm text-muted">{zoneLine}</p> : null}

        {quiet.quiet || nextBoat ? (
          <div className="mt-4 max-w-xl space-y-4">
            {quiet.quiet ? (
              <OffSeasonPanel heading={t("schedule.offSeason.heading")} line={quietLine} />
            ) : null}
            {nextBoat ? (
              <NextBoatCard
                href={`${scheduleTripHref(shopSlug, nextBoat.id, partySize)}#book`}
                when={whenWord(nextBoat.startsAt)}
                time={formatTime(nextBoat.startsAt, locale, shop.timezone)}
                title={nextBoat.title}
                description={nextBoat.description}
                spots={scheduleSeatState(t, nextBoat).text}
                price={seatPriceLabel(nextBoat, currency, locale)}
                skipped={skippedBoats}
                firstSkippedTime={
                  firstSkippedBoat
                    ? formatTime(firstSkippedBoat.startsAt, locale, shop.timezone)
                    : undefined
                }
                filtered={filteredView}
                flat={nextBoatFlat}
                t={t}
              />
            ) : null}
          </div>
        ) : null}
      </header>

      {/* **The board itself, and nothing where there is no board** (N-45).
          A shop with nothing public on the books renders no calendar,
          timezone line or dashed box: the off-season card
          above has already said what there is to say, and a section heading
          over nothing is the page apologising. The frame keeps its own
          terminal state (see the empty state inside). */}
      {hasUpcoming ? (
        <div id="schedule" className="mt-6">
          <div className="mb-2">
            <MonthControls
              {...{ t, locale, monthView, currentMonth, dayKeyOf }}
              weekWindow={rolling?.window}
              weekRows={showsWeekLedger ? weekRows : []}
              railShown={Boolean(prevMonthKey || nextMonthKey || explicitMonth || rolling)}
              railSides={monthRailSides(prevMonthKey, nextMonthKey, monthHref, t)}
              departures={visibleUpcoming}
              toggleHref={viewHref(!monthView, explicitMonth && monthKey(explicitMonth))}
            />
          </div>

          {/* The shop’s lens chips (ADR 20260904-reef-all-the-way-down, D02)
              stay visible; the disclosure holds the advanced controls. The form,
              with its chips and controls, stays directly before the list:
              `e2e/schedule-filters.spec.ts` and `e2e/trip-admission.spec.ts`
              address the departures as `form + ul`. None of it renders in the
              frame: `FilterChips` is a `<nav>` landmark and
              the frame promises the host page none. The URL carries the
              filters and the list re-renders server-side (ADR
              20260812-javascript-is-required). */}
          <ScheduleFilterBar
            partySize={query.partySize ? partySize : null}
            month={month ?? null}
            lenses={lenses}
            activeLens={activeLens}
            lensHref={lensHref}
            tripTypeFilter={tripTypeFilter ?? null}
            hasSpaceFilter={hasSpaceFilter}
            canDiveFilter={canDiveFilter ?? null}
            hideAboveFilter={hideAboveFilter}
            t={t}
          />

          {showsWeekLedger ? (
            <WeekLedger
              rows={weekRows}
              listLabel={t("schedule.tripListLabel")}
              departedSummary={(count) => t("schedule.departedToday", { count })}
              stickyTop="top-(--chrome-h)"
            />
          ) : (
            <EmptyState
              title={filteredView ? t("schedule.filters.noMatches") : t("schedule.noTripsMonth")}
            />
          )}
        </div>
      ) : null}
      {cursors.nextCursor || after || before || explicitMonth ? (
        <SchedulePagerRow
          pager={pager}
          showsBackToNext={Boolean(after || before || explicitMonth)}
          followsWeekLedger={showsWeekLedger}
          t={t}
        />
      ) : null}
      <PromotedDateAsk
        t={t}
        shopSlug={shopSlug}
        locale={locale}
        timeZone={tz}
        quiet={quiet.quiet}
        switches={shop}
        runningLines={runningLines}
        className={SECTION_GAP}
      />
      <ScheduleShelves {...shelfProps} only={leadsCourses ? "rest" : undefined} />
      <Suspense fallback={<ShopReviews pending className={SECTION_GAP} />}>
        <ScheduleReviewsSection
          db={db}
          shop={shop}
          aggregate={reviewAggregate}
          upcoming={upcoming}
          origin={publicAppUrl()}
          locale={locale}
          tz={tz}
          t={t}
        />
      </Suspense>
      <MoreWaysSection
        shop={shop}
        shopSlug={shopSlug}
        quiet={quiet.quiet}
        promotedAsk={runningLines.length > 0}
        everHadDeparture={everHadDeparture}
        locale={locale}
        tz={tz}
        t={t}
      />
      {/* "Our year" and the safety record: the shop's own counts, last, each only with its yes. */}
      <ShopfrontCounts shop={shop} locale={locale} t={t} className={SECTION_GAP} />
    </main>
  );
}
