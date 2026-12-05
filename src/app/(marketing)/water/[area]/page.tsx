import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { MarketingFooter } from "@/components/MarketingFooter";
import { FIGURE_CLASS, SECTION_TITLE_CLASS, SHELL_TITLE_CLASS } from "@/components/ui/typography";
import { getDb } from "@/db/client";
import { WATER_AREAS, type WaterArea, waterArea } from "@/features/public-site/water-areas";
import { type AreaOpenBoat, readWaterToday } from "@/features/public-site/water-today";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { requestLocale, requestReaderUnits } from "@/i18n/request";
import { depthText, diveSiteDepthText, seaStateText, temperatureText } from "@/i18n/unit-labels";
import {
  publicConditionsPath,
  publicTripPath,
  waterAreaPath,
} from "@/lib/public-site/public-routes";
import { openGraphSite } from "@/lib/public-site/site-metadata";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { type AutomatedMarineForecast, seaStateReading } from "@/lib/sites/marine-forecast";
import type { TemperatureUnit } from "@/lib/sites/temperature-units";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatTime, formatTimeZoneGeneric } from "@/lib/time/format";

export const instant = true;

export function generateStaticParams() {
  return WATER_AREAS.map((area) => ({ area: area.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ area: string }>;
}): Promise<Metadata> {
  const area = waterArea((await params).area);
  if (!area) return { title: "The water today — DiveDay" };
  const t = diverTranslator(await requestLocale());
  const title = `${t("waterToday.title")}: ${area.name} — DiveDay`;
  const description = t("waterToday.areaDescription", { area: area.name });
  const canonical = waterAreaPath(area.slug);
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: { ...openGraphSite, title, description, url: canonical },
  };
}

/** The reader's units: their region's when the browser names one, else the language's. */
function pageUnits(
  locale: string,
  reader: { depth: DepthUnit | null; temperature: TemperatureUnit | null },
): { depth: DepthUnit; temperature: TemperatureUnit } {
  const metric = locale.toLowerCase().startsWith("es");
  return {
    depth: reader.depth ?? (metric ? "meters" : "feet"),
    temperature: reader.temperature ?? (metric ? "celsius" : "fahrenheit"),
  };
}

function Reading({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: string | null;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface px-4 py-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={`mt-0.5 ${FIGURE_CLASS}`}>{value}</dd>
      {note ? <dd className="mt-0.5 text-sm text-muted">{note}</dd> : null}
    </div>
  );
}

function windValue(t: DiverTranslator, wind: NonNullable<AutomatedMarineForecast["wind"]>) {
  return wind.direction
    ? t("waterToday.windValue", {
        direction: t(`waterToday.compass.${wind.direction}`),
        speed: wind.speedKnots,
      })
    : t("waterToday.windCalm", { speed: wind.speedKnots });
}

function Numbers({
  t,
  forecast,
  tides,
  locale,
  area,
  units,
}: {
  t: DiverTranslator;
  forecast: AutomatedMarineForecast | null;
  tides: { at: Date; kind: "high" | "low" }[];
  locale: string;
  area: WaterArea;
  units: { depth: DepthUnit; temperature: TemperatureUnit };
}) {
  const time = (at: Date) => formatTime(at, locale, area.timeZone);
  const seaState = seaStateReading(forecast?.surface ?? null);
  const sun = forecast?.sun;
  return (
    <section className="mt-8">
      {forecast ? null : <p className="mb-4 text-muted">{t("waterToday.noForecast")}</p>}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {forecast?.wind ? (
          <Reading
            label={t("waterToday.wind")}
            value={windValue(t, forecast.wind)}
            note={
              forecast.wind.gustsKnots !== null
                ? t("waterToday.gusts", { speed: forecast.wind.gustsKnots })
                : null
            }
          />
        ) : null}
        {forecast?.surface ? (
          <Reading
            label={t("waterToday.seas")}
            value={depthText(t, forecast.surface.waveHeightMeters, units.depth)}
            note={seaState ? seaStateText(t, seaState).label : null}
          />
        ) : null}
        {forecast?.waterTemperatureC != null ? (
          <Reading
            label={t("waterToday.water")}
            value={temperatureText(t, forecast.waterTemperatureC, units.temperature)}
          />
        ) : null}
        {tides.length > 0 ? (
          <div className="rounded-xl border border-border bg-surface px-4 py-3">
            <dt className="text-sm text-muted">{t("waterToday.tides")}</dt>
            {tides.map((turn) => (
              <dd key={turn.at.toISOString()} className="tabular-nums">
                {t(turn.kind === "high" ? "waterToday.high" : "waterToday.low", {
                  time: time(turn.at),
                })}
              </dd>
            ))}
          </div>
        ) : null}
      </dl>
      {forecast ? (
        <p className="mt-3 text-sm text-muted">
          {t("waterToday.forecastFor", { time: time(forecast.validAt) })}
          {sun?.sunrise && sun.sunset
            ? ` · ${t("waterToday.sun", { sunrise: time(sun.sunrise), sunset: time(sun.sunset) })}`
            : null}
        </p>
      ) : null}
    </section>
  );
}

const LIST_CLASS = "mt-3 divide-y divide-border rounded-xl border border-border bg-surface px-4";

function BoatRow({
  t,
  boat,
  time,
}: {
  t: DiverTranslator;
  boat: AreaOpenBoat;
  time: (at: Date) => string;
}) {
  return (
    <li className="flex items-center gap-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {boat.title}
          <span className="font-normal text-muted"> {time(boat.startsAt)}</span>
        </p>
        <p className="text-sm text-muted">
          {t("waterToday.boatLine", { shop: boat.shopName, count: boat.seatsLeft })}
        </p>
      </div>
      <Link
        href={publicTripPath(boat.shopSlug, boat.tripId)}
        className="shrink-0 font-semibold text-primary hover:underline"
        aria-label={`${t("waterToday.book")}: ${boat.title}, ${boat.shopName}`}
      >
        {t("waterToday.book")}
      </Link>
    </li>
  );
}

/**
 * **The water today** for one area (glossary): the morning's numbers, what the
 * area's crews logged yesterday, the boats with seats, and the catalog's sites
 * nearby. Numbers and records only; the page never says how good the diving
 * will be. A section with nothing in it is left out rather than explained.
 */
export default async function WaterAreaPage({ params }: { params: Promise<{ area: string }> }) {
  await connection();
  const area = waterArea((await params).area);
  if (!area) notFound();
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  const [readerUnits, page] = await Promise.all([
    requestReaderUnits(locale),
    getDb().then((db) => readWaterToday(db, { area, now: nowDate() })),
  ]);
  const units = pageUnits(locale, readerUnits);
  const time = (at: Date) => formatTime(at, locale, area.timeZone);

  return (
    <div className="flex flex-1 flex-col">
      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-12 sm:py-16">
        <p className="text-sm font-medium text-muted">{t("waterToday.title")}</p>
        <h1 className={`${SHELL_TITLE_CLASS} mt-1 text-balance`}>{area.name}</h1>
        <p className="mt-2 text-muted">
          {t("waterToday.dateLine", {
            date: formatCalendarDate(page.today, locale),
            zone: formatTimeZoneGeneric(locale, area.timeZone),
          })}
        </p>

        <Numbers
          t={t}
          forecast={page.forecast}
          tides={page.tides}
          locale={locale}
          area={area}
          units={units}
        />

        {page.reports.length > 0 ? (
          <section className="mt-10" aria-labelledby="water-reports">
            <h2 id="water-reports" className={SECTION_TITLE_CLASS}>
              {t("waterToday.reportsTitle")}
            </h2>
            <ul className={LIST_CLASS}>
              {page.reports.map((report) => (
                <li
                  key={`${report.shopSlug}-${report.at.toISOString()}-${report.siteName}`}
                  className="flex items-start gap-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{report.siteName ?? t("waterToday.unnamedSite")}</p>
                    <p className="text-sm text-muted">
                      {[
                        report.visibility
                          ? t("waterToday.visibility", { value: report.visibility })
                          : null,
                        report.current ? t("waterToday.current", { value: report.current }) : null,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  </div>
                  <Link
                    href={publicConditionsPath(report.shopSlug)}
                    className="shrink-0 text-end text-sm text-muted hover:text-primary"
                  >
                    {t("waterToday.reportBy", { shop: report.shopName })}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {page.boats.list.length > 0 ? (
          <section className="mt-10" aria-labelledby="water-boats">
            <h2 id="water-boats" className={SECTION_TITLE_CLASS}>
              {t(page.boats.day === "today" ? "waterToday.boatsToday" : "waterToday.boatsTomorrow")}
            </h2>
            <ul className={LIST_CLASS}>
              {page.boats.list.map((boat) => (
                <BoatRow key={boat.tripId} t={t} boat={boat} time={time} />
              ))}
            </ul>
          </section>
        ) : null}

        {page.sites.length > 0 ? (
          <section className="mt-10" aria-labelledby="water-sites">
            <h2 id="water-sites" className={SECTION_TITLE_CLASS}>
              {t("waterToday.sitesTitle", { area: area.name })}
            </h2>
            <ul className="mt-3 grid gap-x-8 gap-y-5 sm:grid-cols-2">
              {page.sites.map((site) => {
                const depth = diveSiteDepthText(t, site, units.depth);
                return (
                  <li key={site.slug}>
                    <p className="font-medium">
                      {site.name}
                      {depth ? <span className="font-normal text-muted"> · {depth}</span> : null}
                    </p>
                    {site.line ? <p className="mt-0.5 text-sm text-muted">{site.line}</p> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <footer className="mt-12 space-y-1 border-t border-border pt-6 text-sm text-muted">
          <p>
            {t.rich("waterToday.sources", {
              forecast: (chunks) => (
                <a href="https://open-meteo.com/" className="underline hover:text-primary">
                  {chunks}
                </a>
              ),
              tides: (chunks) => (
                <a
                  href="https://tidesandcurrents.noaa.gov/"
                  className="underline hover:text-primary"
                >
                  {chunks}
                </a>
              ),
            })}
          </p>
          <p>{t("waterToday.noVerdict")}</p>
        </footer>
      </main>
      <MarketingFooter />
    </div>
  );
}
