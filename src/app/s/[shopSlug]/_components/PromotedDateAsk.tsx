import { submitInquiryAction } from "@/app/actions/inquiry";
import { DateRequestForm } from "@/components/DateRequestForm";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { RunningPublicSeries } from "@/db/trips/trips";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { dateRequestCopy } from "@/i18n/date-request-copy";
import type { DiverTranslator } from "@/i18n/messages";
import { compareMonths, type MonthRef } from "@/lib/time/calendar";
import { runCadenceWords } from "./run-cadence";

/**
 * Whether the viewed month is at or past the end of what the board holds, so the open-ended runs
 * say they keep going.
 */
export function viewsBoardsEnd(
  viewed: MonthRef,
  lastTripMonth: MonthRef | null,
  /** A month the reader chose, or a default view with nothing further to page to. */
  settled: boolean,
): boolean {
  if (lastTripMonth === null || compareMonths(viewed, lastTripMonth) < 0) return false;
  return settled;
}

/** "Saturday Reef runs every Saturday." */
export function seriesHorizonLines(
  t: DiverTranslator,
  locale: string,
  runs: readonly RunningPublicSeries[],
): string[] {
  return runs.map((run) => {
    const cadence = runCadenceWords(t, locale, run);
    return t("schedule.horizon.runs", { title: run.title, cadence });
  });
}

/**
 * **The ask, promoted** (N-45), and **the board's end**. A shop that switched date requests off
 * (ADR 20261005-optional-shop-features) keeps the sentences without the form.
 */
export function PromotedDateAsk({
  t,
  shopSlug,
  locale,
  timeZone,
  quiet,
  switches,
  runningLines,
  className,
}: {
  t: DiverTranslator;
  shopSlug: string;
  locale: string;
  timeZone: string;
  /** The off-season card is up (`src/features/trips/off-season.ts`). */
  quiet: boolean;
  /**
   * The shop's own switches: date requests at all, and a private charter on
   * the form only for a shop that dives from a boat.
   */
  switches: {
    dateRequestsEnabled: boolean;
    privateChartersEnabled: boolean;
    hasBoatDiving: boolean;
  };
  /** {@link seriesHorizonLines}, from the board's last month on ({@link viewsBoardsEnd}); else empty. */
  runningLines: readonly string[];
  className: string;
}) {
  const atHorizon = runningLines.length > 0;
  if (!switches.dateRequestsEnabled || (!quiet && !atHorizon)) {
    if (!atHorizon) return null;
    return (
      <section aria-labelledby="horizon-heading" className={className}>
        <h2 id="horizon-heading" className="sr-only">
          {t("schedule.horizon.heading")}
        </h2>
        <p className="max-w-prose text-muted text-pretty">
          {[...runningLines, t("schedule.horizon.later")].join(" ")}
        </p>
      </section>
    );
  }
  const copy = dateRequestCopy(t, "dive");
  return (
    <DiverIntlProvider
      locale={locale}
      timeZone={timeZone}
      namespaces={["inquiry", "common", "course"]}
    >
      <DateRequestForm
        submitRequest={submitInquiryAction.bind(null, shopSlug, null)}
        askInterest
        sectionId="request-a-date"
        className={className}
        headingClassName={`font-brand-display ${SECTION_TITLE_CLASS}`}
        contactEmail={null}
        contactPhone={null}
        offerCharter={switches.privateChartersEnabled && switches.hasBoatDiving}
        copy={
          quiet
            ? { ...copy, heading: t("schedule.offSeason.requestHeading") }
            : {
                ...copy,
                heading: t("schedule.horizon.requestHeading"),
                intro: [...runningLines, t("schedule.horizon.later")].join(" "),
              }
        }
      />
    </DiverIntlProvider>
  );
}
