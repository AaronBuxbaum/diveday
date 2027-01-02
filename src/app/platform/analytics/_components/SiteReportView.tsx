import type { ReactNode } from "react";
import { SectionCard, sectionCardClass } from "@/components/ui/card";
import { FilterChips } from "@/components/ui/FilterChips";
import { ProgressBar } from "@/components/ui/ProgressBar";
import {
  BANNER_TITLE_CLASS,
  FIGURE_LARGE_CLASS,
  SECTION_TITLE_CLASS,
} from "@/components/ui/typography";
import type { SiteReport } from "@/features/reports/site-report";
import { SITE_PERIODS, type SiteTotals } from "@/features/reports/site-totals";
import type { DiverLocale } from "@/i18n/settings";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { ratingFor, type WebVitalName } from "@/lib/platform/observability/web-vitals";
import { DIRECT_SOURCE } from "@/lib/reports/site-visits";
import { calendarDateToUtcMidnight } from "@/lib/time/calendar-date";
import { formatDateWithYear, formatShortDate } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { PlatformPages } from "../../_components/PlatformPages";

const FRAME_CLASS = "mx-auto w-full max-w-5xl px-6 py-16";
const STEPS = ["visitors", "demo", "contact", "setup"] as const;
const STEP_LABEL = {
  visitors: "visited",
  demo: "demo",
  contact: "contact",
  setup: "setup",
} as const;
const STEPS_CLASS = "mt-10 grid grid-cols-2 gap-3 lg:grid-cols-4";
const COLUMNS_CLASS = "mt-10 grid items-start gap-x-8 gap-y-10 lg:grid-cols-2";
const RATING_INK = {
  good: "text-success-strong",
  needs_improvement: "text-warning-strong",
  poor: "text-danger",
} as const;

type ListRow = {
  key: string;
  name: ReactNode;
  figure: ReactNode;
  detail?: ReactNode;
  share?: number;
};

function Listing({
  title,
  note,
  rows,
  t,
}: {
  title: string;
  note?: string;
  rows: ListRow[];
  t: StaffTranslator;
}) {
  return (
    <section className="min-w-0">
      <h2 className={SECTION_TITLE_CLASS}>{title}</h2>
      {note ? <p className="mt-1 text-sm text-muted">{note}</p> : null}
      <SectionCard padding="none" className="mt-3">
        {rows.length === 0 ? (
          <p className="px-4 py-3.5 text-muted sm:px-5">{t("platform.analytics.none")}</p>
        ) : (
          <ul className="divide-y divide-border px-4 sm:px-5">
            {rows.map((row) => (
              <li key={row.key} className="py-3">
                <div className="flex items-baseline justify-between gap-4">
                  <span className="min-w-0 text-base wrap-anywhere">{row.name}</span>
                  <span className="shrink-0 text-end text-sm tabular-nums">{row.figure}</span>
                </div>
                {row.detail ? <p className="mt-0.5 text-sm text-muted">{row.detail}</p> : null}
                {row.share === undefined ? null : (
                  <ProgressBar
                    aria-hidden="true"
                    className="mt-2 h-1.5"
                    segments={[{ key: "share", fraction: row.share, className: "bg-primary" }]}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </section>
  );
}

function DailyVisitors({
  days,
  locale,
  t,
}: {
  days: SiteReport["days"];
  locale: DiverLocale;
  t: StaffTranslator;
}) {
  const most = Math.max(1, ...days.map(({ visitors }) => visitors));
  const name = (day: SiteReport["days"][number]["day"]) =>
    formatShortDate(calendarDateToUtcMidnight(day), locale, "UTC");
  const first = days[0];
  const last = days.at(-1);
  return (
    <figure className="mt-8">
      <figcaption className="flex justify-between text-sm text-muted">
        <span>{t("platform.analytics.daily")}</span>
        <span className="tabular-nums">{most}</span>
      </figcaption>
      <ol className="mt-2 flex h-32 items-end gap-0.5 border-b border-border-strong">
        {days.map(({ day, visitors }) => {
          const words = t("platform.analytics.dayCount", { day: name(day), count: visitors });
          return (
            <li key={day} title={words} className="flex h-full min-w-0 flex-1 items-end">
              <span className="sr-only">{words}</span>
              <span
                aria-hidden="true"
                className="block w-full rounded-t-sm bg-primary"
                style={{ height: `${(visitors / most) * 100}%` }}
              />
            </li>
          );
        })}
      </ol>
      <div aria-hidden="true" className="mt-1 flex justify-between text-sm text-muted">
        <span>{first ? name(first.day) : null}</span>
        <span>{last ? name(last.day) : null}</span>
      </div>
    </figure>
  );
}

function Steps({
  totals,
  before,
  t,
}: {
  totals: SiteTotals;
  before: SiteTotals;
  t: StaffTranslator;
}) {
  return (
    <section aria-label={t("platform.analytics.steps")}>
      <dl className={STEPS_CLASS}>
        {STEPS.map((step) => (
          <div key={step} className={`flex flex-col ${sectionCardClass()}`}>
            <dt className="text-sm text-muted">{t(`platform.analytics.${STEP_LABEL[step]}`)}</dt>
            <dd className="mt-auto pt-1">
              <span className={`block ${FIGURE_LARGE_CLASS}`}>{totals[step]}</span>
              <span className="text-sm text-muted">
                {t("platform.analytics.before", { count: before[step] })}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function PageSpeed({
  page,
  t,
  locale,
}: {
  page: SiteReport["speeds"][number];
  t: StaffTranslator;
  locale: DiverLocale;
}) {
  const number = (value: number, options: Intl.NumberFormatOptions) =>
    cachedFormatter("num", Intl.NumberFormat, locale, options).format(value);
  const measures: { name: WebVitalName; label: string; value: number | null; words: string }[] = [
    {
      name: "LCP",
      label: t("platform.analytics.loads"),
      value: page.lcp,
      words: number((page.lcp ?? 0) / 1000, {
        style: "unit",
        unit: "second",
        maximumFractionDigits: 1,
      }),
    },
    {
      name: "INP",
      label: t("platform.analytics.responds"),
      value: page.inp,
      words: number(page.inp ?? 0, {
        style: "unit",
        unit: "millisecond",
        maximumFractionDigits: 0,
      }),
    },
    {
      name: "CLS",
      label: t("platform.analytics.moves"),
      value: page.cls,
      words: number(page.cls ?? 0, { maximumFractionDigits: 2 }),
    },
  ];
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-1">
      {measures.flatMap(({ name, label, value, words }) => {
        if (value === null) return [];
        const rating = ratingFor(name, value);
        return [
          <span key={name}>
            {label}{" "}
            <span className={`font-medium ${RATING_INK[rating]}`}>
              {words} ({t(`platform.analytics.rating.${rating}`)})
            </span>
          </span>,
        ];
      })}
    </span>
  );
}

/** What `/platform/analytics` says: who came, from where, what it led to, and how it felt. */
export function SiteReportView({ locale, report }: { locale: DiverLocale; report: SiteReport }) {
  const t = staffTranslator(locale);
  const { totals, before, period } = report;
  const visitors = (count: number) => t("platform.analytics.visitors", { count });
  const share = (count: number) => (totals.visitors > 0 ? count / totals.visitors : 0);
  const sourceName = ({ source, campaign }: SiteReport["sources"][number]) => {
    const name = source === DIRECT_SOURCE ? t("platform.analytics.direct") : source;
    return campaign ? `${name} (${campaign})` : name;
  };
  const pageRows = (rows: SiteReport["pages"]): ListRow[] =>
    rows.map((row) => ({
      key: row.page,
      name: <code>{row.page}</code>,
      figure: visitors(row.visitors),
      detail: t("platform.analytics.views", { count: row.views }),
    }));

  return (
    <main className="flex-1">
      <div className={FRAME_CLASS}>
        <PlatformPages current="analytics" t={t} />
        <h1 className={BANNER_TITLE_CLASS}>
          {t("platform.analytics.headline", { count: totals.visitors })}
        </h1>
        <p className="mt-3 text-sm text-muted">
          {t("platform.analytics.window", { days: Number(period.length), before: before.visitors })}
        </p>
        <FilterChips
          label={t("platform.analytics.period")}
          className="mt-5"
          chips={SITE_PERIODS.map((length) => ({
            key: length,
            href: `/platform/analytics?days=${length}`,
            active: length === period.length,
            label: t("platform.analytics.days", { days: Number(length) }),
          }))}
        />
        <DailyVisitors days={report.days} locale={locale} t={t} />
        <Steps totals={totals} before={before} t={t} />

        <div className={COLUMNS_CLASS}>
          <Listing
            title={t("platform.analytics.sources")}
            t={t}
            rows={report.sources.map((row) => ({
              key: `${row.source} ${row.campaign}`,
              name: sourceName(row),
              figure: visitors(row.visitors),
              detail: t("platform.analytics.ledTo", {
                demo: row.demo,
                contact: row.contact,
                setup: row.setup,
              }),
              share: share(row.visitors),
            }))}
          />
          <Listing title={t("platform.analytics.pages")} t={t} rows={pageRows(report.pages)} />
          <Listing
            title={t("platform.analytics.shops")}
            t={t}
            rows={report.shops.map((shop) => ({
              key: shop.slug,
              name: shop.name,
              figure: t("platform.analytics.staffDays", { count: shop.staffDays }),
              detail: (
                <>
                  {t("platform.analytics.shopPublic", {
                    divers: shop.divers,
                    bookings: shop.bookings,
                  })}
                  {shop.lastStaffAt ? (
                    <span className="block">
                      {t("platform.analytics.lastStaff", {
                        date: formatDateWithYear(shop.lastStaffAt, locale, "UTC"),
                      })}
                    </span>
                  ) : null}
                </>
              ),
            }))}
          />
          <Listing title={t("platform.analytics.screens")} t={t} rows={pageRows(report.screens)} />
          <Listing
            title={t("platform.analytics.speed")}
            note={t("platform.analytics.speedNote")}
            t={t}
            rows={report.speeds.map((page) => ({
              key: page.page,
              name: <code>{page.page}</code>,
              figure: t("platform.analytics.views", { count: page.visits }),
              detail: <PageSpeed page={page} t={t} locale={locale} />,
            }))}
          />
          <div className="min-w-0 space-y-10">
            <Listing
              title={t("platform.analytics.places")}
              t={t}
              rows={report.places.map((place) => ({
                key: place.timeZone,
                name: place.timeZone.replaceAll("_", " "),
                figure: visitors(place.visitors),
                share: share(place.visitors),
              }))}
            />
            <Listing
              title={t("platform.analytics.devices")}
              t={t}
              rows={report.devices.map(({ device, visitors: count }) => ({
                key: device,
                name: t(`platform.analytics.${device}`),
                figure: visitors(count),
                share: share(count),
              }))}
            />
          </div>
        </div>
      </div>
    </main>
  );
}

export function SiteReportFallback() {
  const bar = "rounded bg-surface-sunken";
  return (
    <main className="flex-1 animate-pulse">
      <div className={FRAME_CLASS}>
        <div className={`mb-10 min-h-11 w-64 ${bar}`} />
        <div className={`h-lh w-48 ${BANNER_TITLE_CLASS} ${bar}`} />
        <div className={`mt-3 h-lh w-72 max-w-full text-sm ${bar}`} />
        <div className={`mt-5 min-h-11 w-64 ${bar}`} />
        <div className={`mt-8 h-44 ${bar}`} />
        <div className={STEPS_CLASS}>
          {STEPS.map((step) => (
            <div key={step} className={`h-28 ${sectionCardClass()}`} />
          ))}
        </div>
        <div className={COLUMNS_CLASS}>
          {[0, 1].map((column) => (
            <div key={column}>
              <div className={`h-lh w-40 ${SECTION_TITLE_CLASS} ${bar}`} />
              <div className={`mt-3 h-64 ${sectionCardClass()}`} />
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
