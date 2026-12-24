import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ShopReviews } from "@/components/ShopReviews";
import { getDb } from "@/db/client";
import { connectionForRoute } from "@/features/platform/render-connection";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { requestTranslator } from "@/i18n/request";
import { publicAppUrl } from "@/lib/messages/notifications";
import { publicCoursesPath } from "@/lib/public-site/public-routes";
import { monthLabel } from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";
import { ClassroomRequest } from "./_components/ClassroomRequest";
import { MoreWaysSection } from "./_components/MoreWaysSection";
import { PromotedDateAsk } from "./_components/PromotedDateAsk";
import { ScheduleHeading } from "./_components/ScheduleHeading";
import { SchedulePagerRow } from "./_components/SchedulePagerRow";
import { SchedulePaperSheet, scheduleSheetEmpty } from "./_components/SchedulePaperSheet";
import { ScheduleReviewsSection } from "./_components/ScheduleReviewsSection";
import { ScheduleShelves } from "./_components/ScheduleShelves";
import { ShopfrontCounts } from "./_components/ShopfrontCounts";
import { ShopPick } from "./_components/ShopPick";
import { ShopWelcome } from "./_components/ShopWelcome";
import { readScheduleBoard } from "./_components/schedule-board";
import type { ScheduleQuery } from "./_components/schedule-view";
import { SECTION_GAP, SHOP_MAIN_CLASS } from "./_components/shop-main";
import { UpcomingDepartures } from "./_components/UpcomingDepartures";
// Request reads stream inside the loading boundary (ADR 20260804-instant-navigation).
export const instant = true;

export { scheduleMetadata as generateMetadata } from "./_components/schedule-metadata";

/** The public, embeddable dive schedule and root of a shop's diver namespace. */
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
  const db = await getDb();
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) {
    notFound();
  }

  const tz = shop.timezone;
  const { locale, t } = await requestTranslator(shop.defaultLocale);
  const now = nowDate();

  const board = await readScheduleBoard(db, shop, query, { now, locale, t });
  const {
    explicitMonth,
    hasUpcoming,
    quiet,
    quietLine,
    reviewAggregate,
    runningLines,
    shelfCourses,
    showsWeekLedger,
    view,
    weekRows,
    zoneLine,
  } = board;
  const { after, before } = query;
  const shelfProps = {
    ...{ shop, shopSlug, locale, t, tz, courses: shelfCourses, aggregate: reviewAggregate },
    ...{ staffProfiles: board.staffProfiles, boats: board.boats, className: SECTION_GAP },
  };
  const leadsCourses = shop.storefrontLeads === "courses" && shelfCourses.length > 0;

  return (
    <main className={SHOP_MAIN_CLASS}>
      <ClassroomRequest shop={shop} query={query} locale={locale} />
      <SchedulePaperSheet
        shop={shop}
        shopSlug={shopSlug}
        rows={showsWeekLedger ? weekRows : []}
        view={{
          ...view,
          monthLabel: explicitMonth ? monthLabel(board.currentMonth, locale) : null,
          lensName: board.activeLens?.name ?? null,
        }}
        lead={quiet.quiet ? [t("schedule.offSeason.heading"), quietLine] : [zoneLine]}
        empty={scheduleSheetEmpty(t, board.filteredView, hasUpcoming)}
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
      <ShopPick
        {...{ db, shop, shopSlug, partySize: board.partySize, locale, t }}
        className="mb-10"
      />
      {leadsCourses ? <ScheduleShelves {...shelfProps} only="courses" /> : null}
      <ScheduleHeading board={board} shop={shop} locale={locale} t={t} />

      {hasUpcoming ? <UpcomingDepartures board={board} shop={shop} locale={locale} t={t} /> : null}
      {board.cursors.nextCursor || after || before || explicitMonth ? (
        <SchedulePagerRow
          pager={board.pager}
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
          upcoming={board.upcoming}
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
        everHadDeparture={board.everHadDeparture}
        locale={locale}
        tz={tz}
        t={t}
      />
      {/* "Our year" and the safety record: the shop's own counts, last, each only with its yes. */}
      <ShopfrontCounts shop={shop} locale={locale} t={t} className={SECTION_GAP} />
    </main>
  );
}
