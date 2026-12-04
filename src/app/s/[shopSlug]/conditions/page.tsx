import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import { ITEM_TITLE_CLASS, LEAD_TITLE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import { getDb } from "@/db/client";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { type MorningReportDive, readMorningReport } from "@/features/public-site/morning-report";
import { marineLifeNamesIn } from "@/i18n/marine-life-labels";
import type { DiverTranslator } from "@/i18n/messages";
import { requestTranslator } from "@/i18n/request";
import { publicConditionsPath, publicTripPath } from "@/lib/public-site/public-routes";
import { openGraphSite, shopSearchListingRobots } from "@/lib/public-site/site-metadata";
import {
  type CalendarDate,
  calendarDateInTimezone,
  formatCalendarDate,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatTime, formatWeekdayShortTime } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";

export const instant = true;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}): Promise<Metadata> {
  const { shopSlug } = await params;
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) return { title: "Morning Report — DiveDay" };
  const { t } = await requestTranslator(shop.defaultLocale);
  const title = `${t("morningReport.title")} — ${shop.name}`;
  const description = t("morningReport.description", { shop: shop.name });
  const canonical = publicConditionsPath(shop.slug);
  return {
    title,
    description,
    alternates: { canonical },
    robots: shopSearchListingRobots(shop),
    openGraph: { ...openGraphSite, title, description, url: canonical },
  };
}

function dayHeading(t: DiverTranslator, date: CalendarDate, today: CalendarDate, locale: string) {
  if (date === today) return t("morningReport.today");
  if (date === shiftCalendarDate(today, -1)) return t("morningReport.yesterday");
  return formatCalendarDate(date, locale);
}

/** One dive's record: where, then the crew's own words, then what they saw. */
function ReportEntry({
  dive,
  t,
  locale,
  timeZone,
  speciesName,
}: {
  dive: MorningReportDive;
  t: DiverTranslator;
  locale: string;
  timeZone: string;
  speciesName: (entry: MorningReportDive["species"][number]) => string | null;
}) {
  const seen = dive.species.map(speciesName).filter((name): name is string => Boolean(name));
  const facts = [
    dive.visibility ? { label: t("morningReport.visibility"), value: dive.visibility } : null,
    dive.current ? { label: t("morningReport.current"), value: dive.current } : null,
  ].filter((fact): fact is { label: string; value: string } => fact !== null);
  return (
    <li className="grid gap-x-6 gap-y-2 border-t border-border py-6 sm:grid-cols-[5.5rem_1fr]">
      <p className="text-sm text-muted tabular-nums sm:pt-1.5">
        {formatTime(dive.at, locale, timeZone)}
      </p>
      <div className="min-w-0">
        <h3 className={LEAD_TITLE_CLASS}>{dive.siteName ?? t("morningReport.unnamedSite")}</h3>
        {dive.boatName ? <p className="mt-0.5 text-sm text-muted">{dive.boatName}</p> : null}
        {facts.length > 0 ? (
          <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-3">
            {facts.map((fact) => (
              <div key={fact.label}>
                <dt className="text-sm text-muted">{fact.label}</dt>
                <dd className={SUB_TITLE_CLASS}>{fact.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {seen.length > 0 ? (
          <p className="mt-4 text-base">
            <span className="text-muted">{t("morningReport.seen")} </span>
            {cachedFormatter("list", Intl.ListFormat, locale, { type: "conjunction" }).format(seen)}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/**
 * **The Morning Report** (glossary): what the shop's crews wrote down after
 * each dive this past week, newest first, and the next boat with space. Every
 * line is a record the crew made; the page adds no word about how good the
 * diving was. Its own Features switch, off until the owner turns it on.
 */
export default async function MorningReportPage({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}) {
  await connection();
  const { shopSlug } = await params;
  const shop = await shopBySlugCached(shopSlug);
  if (!shop?.morningReportEnabled) notFound();
  const { locale, t } = await requestTranslator(shop.defaultLocale);
  const now = nowDate();
  const timeZone = shop.timezone;
  const report = await readMorningReport(await getDb(), { shopId: shop.id, timeZone, now });
  const today = calendarDateInTimezone(now, timeZone);
  const names = marineLifeNamesIn(locale);
  const speciesName = (entry: MorningReportDive["species"][number]) =>
    entry.slug ? (names.get(entry.slug) ?? null) : entry.name;

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
      <ShopPageHeader
        eyebrow={t("morningReport.eyebrow")}
        title={t("morningReport.title")}
        description={t("morningReport.description", { shop: shop.name })}
      />
      {report.next ? (
        <section className="mb-10 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-primary-tint px-5 py-4">
          <div>
            <h2 className="text-sm text-muted">{t("morningReport.nextTitle")}</h2>
            <p className={ITEM_TITLE_CLASS}>
              {report.next.title}
              <span className="font-normal text-muted">
                {" "}
                {formatWeekdayShortTime(report.next.startsAt, locale, timeZone)}
              </span>
            </p>
            <p className="text-sm">
              {t("morningReport.nextSeats", { count: report.next.seatsLeft })}
            </p>
          </div>
          <Link href={publicTripPath(shop.slug, report.next.id)} className={buttonClass()}>
            {t("morningReport.nextCta")}
          </Link>
        </section>
      ) : null}
      {report.days.length === 0 ? (
        <p className="border-t border-border py-10 text-lg text-muted">
          {t("morningReport.empty")}
        </p>
      ) : (
        <div className="space-y-10">
          {report.days.map((day) => (
            <section key={day.date} aria-labelledby={`day-${day.date}`}>
              <h2 id={`day-${day.date}`} className="mb-1 text-base font-semibold">
                {dayHeading(t, day.date, today, locale)}
              </h2>
              <ol>
                {day.dives.map((dive) => (
                  <ReportEntry
                    key={`${dive.tripId}-${dive.diveNumber}`}
                    dive={dive}
                    t={t}
                    locale={locale}
                    timeZone={timeZone}
                    speciesName={speciesName}
                  />
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
