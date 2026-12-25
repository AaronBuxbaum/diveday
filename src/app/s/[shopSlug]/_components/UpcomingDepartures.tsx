import { EmptyState } from "@/components/EmptyState";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import type { DiverTranslator } from "@/i18n/messages";
import { monthKey } from "@/lib/time/calendar";
import { monthRailSides } from "./identity-band";
import { MonthControls } from "./MonthControls";
import { ScheduleFilterBar } from "./ScheduleFilterBar";
import type { ScheduleBoard } from "./schedule-board";
import { scheduleViewLinks } from "./schedule-view";
import { WeekLedger } from "./WeekLedger";

type Shop = NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;

/**
 * The shop’s lens chips (ADR 20260904-reef-all-the-way-down, D02)
 * stay visible; the disclosure holds the advanced controls. The form,
 * with its chips and controls, stays directly before the list:
 * `e2e/schedule-filters.spec.ts` and `e2e/trip-admission.spec.ts`
 * address the departures as `form + ul`. None of it renders in the
 * frame: `FilterChips` is a `<nav>` landmark and
 * the frame promises the host page none. The URL carries the
 * filters and the list re-renders server-side (ADR
 * 20260812-javascript-is-required).
 */
export function UpcomingDepartures({
  board,
  shop,
  locale,
  t,
}: {
  board: ScheduleBoard;
  shop: Shop;
  locale: string;
  t: DiverTranslator;
}) {
  const {
    explicitMonth,
    filteredView,
    nextMonthKey,
    prevMonthKey,
    rolling,
    showsWeekLedger,
    view,
    visibleUpcoming,
    weekRows,
  } = board;
  const monthView = view.monthView ?? false;
  const { monthHref, lensHref, viewHref } = scheduleViewLinks(view);
  return (
    <div id="schedule" className="mt-6">
      <div className="mb-2">
        <MonthControls
          {...{ t, locale, monthView, currentMonth: board.currentMonth, dayKeyOf: board.dayKeyOf }}
          weekWindow={rolling?.window}
          weekRows={showsWeekLedger ? weekRows : []}
          railShown={Boolean(prevMonthKey || nextMonthKey || explicitMonth || rolling)}
          railSides={monthRailSides(prevMonthKey, nextMonthKey, monthHref, t)}
          departures={visibleUpcoming}
          toggleHref={viewHref(!monthView, explicitMonth && monthKey(explicitMonth))}
        />
      </div>

      <ScheduleFilterBar
        partySize={view.partySize ?? null}
        month={view.month ?? null}
        lenses={board.lenses}
        activeLens={board.activeLens}
        lensHref={lensHref}
        tripTypeFilter={view.tripTypeFilter ?? null}
        hasSpaceFilter={view.hasSpaceFilter}
        canDiveFilter={view.canDiveFilter ?? null}
        hideAboveFilter={view.hideAboveFilter}
        locale={locale}
        timeZone={shop.timezone}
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
  );
}
