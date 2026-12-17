import { cacheLife } from "next/cache";
import { yearCardCopy } from "@/app/_og/year-card-copy";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { getDb } from "@/db/client";
import { cacheStamp, reportCacheRead } from "@/features/platform/runtime-cache";
import { getShopYear } from "@/features/reports/reporting";
import { summarizeShopYear } from "@/features/reports/shop-year";
import type { DiverTranslator } from "@/i18n/messages";
import { currentShopSeason, type SeasonStart } from "@/lib/reports/season";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * **The year's counts, read at most once an hour per shop and day**: a five-statement aggregate
 * over the whole year, for a sentence that changes once a day, used to run on every anonymous view
 * of the shopfront.
 */
async function publicShopYear(
  shopId: string,
  timeZone: string,
  season: SeasonStart,
  // Read by nothing in the body: it is here to be part of the cache key.
  _shopDay: CalendarDate,
) {
  "use cache";
  cacheLife("hours");
  const now = nowDate();
  // The shop's season, as on its own year page.
  const year = await getShopYear(await getDb(), shopId, {
    timeZone,
    now,
    ...currentShopSeason(now, timeZone, season),
  });
  return { year, computedAtMs: cacheStamp() };
}

/**
 * **"Our year" at the foot of the shopfront** — the Reports year card's sentence ("312 divers. 140
 * boats out. 18 reefs and wrecks.") where a diver comparing shops reads it.
 */
export async function OurYearSection({
  shop,
  locale,
  t,
  className = "",
}: {
  shop: {
    id: string;
    name: string;
    timezone: string;
    seasonStartMonth: number;
    seasonStartDay: number;
    publicYearEnabled: boolean;
  };
  locale: string;
  t: DiverTranslator;
  className?: string;
}) {
  // The shop's yes: without it the section is nothing at all.
  if (!shop.publicYearEnabled) return null;
  const shopDay = calendarDateInTimezone(nowDate(), shop.timezone);
  const cached = await publicShopYear(
    shop.id,
    shop.timezone,
    { month: shop.seasonStartMonth, day: shop.seasonStartDay },
    shopDay,
  );
  reportCacheRead("our_year", cached.computedAtMs, { shopId: shop.id });
  const year = summarizeShopYear(cached.year);
  if (!year.hasActivity) return null;
  const copy = yearCardCopy({ shopName: shop.name, year, t, locale });
  return (
    <OurYearPanel
      className={className}
      heading={t("shopYear.panel.heading")}
      range={copy.range}
      sentence={ourYearSentence(year, copy.sentence, t)}
    />
  );
}

/** The year's one sentence, sites and all only when the count is believable. */
export function ourYearSentence(
  year: { siteCount: number; divers: number; boatsOut: number },
  withSites: string,
  t: DiverTranslator,
): string {
  return year.siteCount >= MIN_SITES_TO_PUBLISH
    ? withSites
    : t("shopYear.panel.sentenceNoSites", { divers: year.divers, boats: year.boatsOut });
}

/** Below this many planned sites the year's sentence leaves the sites out. */
const MIN_SITES_TO_PUBLISH = 2;

/** The panel itself: a heading, the range it covers, and the one sentence. */
export function OurYearPanel({
  heading,
  range,
  sentence,
  className = "",
}: {
  heading: string;
  range: string;
  sentence: string;
  className?: string;
}) {
  return (
    <section aria-labelledby="our-year" className={className}>
      <h2 id="our-year" className={SECTION_TITLE_CLASS}>
        {heading}
      </h2>
      <p className="mt-1 text-sm text-muted">{range}</p>
      <p className="mt-3 text-lg font-medium text-foreground">{sentence}</p>
    </section>
  );
}
