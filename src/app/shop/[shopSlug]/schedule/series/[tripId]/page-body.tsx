import { notFound } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { resolveTripNotice } from "@/app/shop/[shopSlug]/trips/[id]/_components/trip-notice-resolution";
import {
  applySeriesDetailsAction,
  cancelOffCadenceSeriesAction,
  cancelSeriesAction,
  setSeriesRepeatAction,
  updateSeriesCadenceAction,
} from "@/app/shop/[shopSlug]/trips/[id]/series-actions";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { sectionCardClass } from "@/components/ui/card";
import { getSeriesPage } from "@/features/trips/trip-page";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { repeatsRowText } from "@/i18n/series-sentences";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatShortDate, weekdayNames } from "@/lib/time/format";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { SeriesCadenceEditor, SeriesMoreActions } from "./_components/SeriesSection";

const CADENCE_WORDS = [
  "schedule.builder.howOftenLabel",
  "schedule.builder.doesntRepeat",
  "schedule.builder.everyWeek",
  "schedule.builder.every2Weeks",
  "schedule.builder.every4Weeks",
  "schedule.builder.endsLabel",
  "schedule.builder.endsNever",
  "schedule.builder.endsOnChoice",
  "schedule.builder.repeatsOnLabel",
  "schedule.builder.everyDay",
  "schedule.builder.endsOnLabel",
] as const;

/**
 * **A run, under Schedule** (ADR 20261117-trip-page-clock): the cadence, and the run-wide acts
 * (apply this date's details to every upcoming date, stop or start repeating, cancel every upcoming
 * date), opened from one of its dates.
 */
export async function SeriesPageBody({
  surface: { db, shop, session },
  params: { shopSlug, tripId },
  searchParams: { notice, count, form },
}: StaffPageBodyProps<
  { shopSlug: string; tripId: string },
  { notice?: string; count?: string; form?: string }
>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const reading = await getSeriesPage(db, shop, tripId, session.user.personId);
  if (!reading) notFound();
  const { overview, series, mayRefund } = reading;
  const run = { tripId, seriesId: series.id };
  const status = resolveTripNotice({ notice, count, form, tripId, locale });
  const crewNames = overview.staff
    .filter((entry) => overview.crew.crewIds.includes(entry.person.id))
    .map((entry) => entry.person.fullName);
  // A call-off by a staffer who may not refund leaves the card refunds for an
  // owner or manager (H-20261013-call-off-queues-refunds).
  const refundsHeld = !mayRefund;
  return (
    <StaffPage>
      <ShopPageHeader
        eyebrow={overview.trip.title}
        returnTo={shopPath(shopSlug, "trips", tripId)}
        title={t("trips.about.repeats")}
        description={repeatsRowText(t, locale, series)}
      />
      {overview.canConfigure ? (
        <div className="mt-8 space-y-6">
          <section className={sectionCardClass({ padding: "lg" })}>
            <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={CADENCE_WORDS}>
              <SeriesCadenceEditor
                intervalWeeks={series.intervalWeeks}
                weekdays={series.weekdayMask}
                endsOn={series.endsOn}
                anchorDate={series.anchorDate}
                offCadence={overview.offCadence.map((date) => ({
                  id: date.id,
                  title: date.title,
                  // Formatted here, where the request locale and the shop's zone
                  // both are: the panel is handed words, never instants.
                  label: formatShortDate(date.startsAt, locale, shop.timezone),
                  booked: date.booked,
                }))}
                weekdayNames={weekdayNames(locale)}
                status={status?.form === "series" ? status : undefined}
                cadenceAction={updateSeriesCadenceAction.bind(null, run)}
                cancelOffCadenceAction={cancelOffCadenceSeriesAction.bind(null, run)}
                refundsHeld={refundsHeld}
                locale={locale}
              />
            </StaffIntlProvider>
          </section>
          <section
            className={sectionCardClass({
              padding: "lg",
              className: "flex flex-col items-start gap-2",
            })}
          >
            <SeriesMoreActions
              series={series}
              crewNames={crewNames}
              applyAction={applySeriesDetailsAction.bind(null, run)}
              cancelAction={cancelSeriesAction.bind(null, run)}
              repeatAction={setSeriesRepeatAction.bind(null, run)}
              refundsHeld={refundsHeld}
              locale={locale}
            />
          </section>
        </div>
      ) : null}
    </StaffPage>
  );
}
