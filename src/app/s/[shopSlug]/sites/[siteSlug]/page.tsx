import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { EmptyState } from "@/components/EmptyState";
import { JsonLd } from "@/components/JsonLd";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import type { SiteBriefing } from "@/components/SiteBriefing";
import { TripLookFor, TripRoutes, TripSiteNotes } from "@/components/SiteBriefing";
import { StoredPhoto } from "@/components/StoredPhoto";
import { buttonClass } from "@/components/ui/button";
import { GroupLabel } from "@/components/ui/group-label";
import { LedgerRow } from "@/components/ui/ledger";
import { getDb } from "@/db/client";
import { withTranslatedFields } from "@/db/shop-setup/shop-text-translations";
import { listUpcomingDeparturesForSite } from "@/db/sites/dive-site-departures";
import { getDiveSiteBySlug, listDiveSiteBriefingExtras } from "@/db/sites/dive-sites";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { diveSiteDifficultyLabel } from "@/i18n/dive-site-labels";
import { fieldGuideCards } from "@/i18n/marine-life-labels";
import type { DiverTranslator } from "@/i18n/messages";
import { tripRequirementList } from "@/i18n/readiness-labels";
import { requestReaderUnits, requestTranslator } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import { diveSiteDepthText } from "@/i18n/unit-labels";
import { publicAppUrl } from "@/lib/messages/notifications";
import {
  publicDiveSitePath,
  publicSchedulePath,
  publicTripPath,
} from "@/lib/public-site/public-routes";
import { openGraphSite, shopSearchListingRobots } from "@/lib/public-site/site-metadata";
import { diveSitePageJsonLd } from "@/lib/public-site/structured-data";
import { parseDiveSiteSlug } from "@/lib/sites/dive-site-slug";
import { nowDate } from "@/lib/time/clock";
import { formatShortDate, formatTimeRange } from "@/lib/time/format";
import { serviceWindowCoversInstant, serviceWindowFrom } from "@/lib/trips/service-window";
import { capacityLabel } from "@/lib/trips/trips";

// `instant = true`: the frame paints from this segment's `loading.tsx` while every request-scoped
// read below streams into it (ADR 20260804-instant-navigation).
export const instant = true;

/** The site row a public URL names, with its shop — or nothing, twice over. */
const resolveSite = cache(async (shopSlug: string, siteSlug: string) => {
  const slug = parseDiveSiteSlug(siteSlug);
  if (!slug) return null;
  const db = await getDb();
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) return null;
  const site = await getDiveSiteBySlug(db, shop.id, slug);
  // A site the shop closed for today has no public page,
  // read on the shop's own day; the staff library keeps it.
  if (
    !site ||
    serviceWindowCoversInstant(
      serviceWindowFrom(site.closedFrom, site.closedUntil, site.closureReason),
      nowDate(),
      shop.timezone,
    )
  ) {
    return null;
  }
  return { db, shop, site };
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shopSlug: string; siteSlug: string }>;
}): Promise<Metadata> {
  const { shopSlug, siteSlug } = await params;
  const resolved = await resolveSite(shopSlug, siteSlug);
  if (!resolved) return { title: "Dive site — DiveDay" };
  const { shop, site } = resolved;
  const canonical = publicDiveSitePath(shop.slug, site.slug);
  const title = `${site.name} — ${shop.name}`;
  // The shop's own one-line summary of the place, or nothing.
  const description = site.description ?? undefined;
  return {
    title,
    description,
    alternates: { canonical },
    robots: shopSearchListingRobots(shop),
    openGraph: { ...openGraphSite, title, description, url: canonical },
  };
}

type Resolved = NonNullable<Awaited<ReturnType<typeof resolveSite>>>;

async function siteFacts(
  site: Resolved["site"],
  shop: Resolved["shop"],
  locale: DiverLocale,
  t: DiverTranslator,
) {
  // The recorded range in the shop's unit, the same line the departure page's day rows print, so
  // the two surfaces never name different depths for one reef.
  const readerDepth = (await requestReaderUnits(locale)).depth;
  const depth = diveSiteDepthText(t, site, shop.depthUnit, readerDepth);
  const difficulty = site.difficultyLevel ? diveSiteDifficultyLabel(site.difficultyLevel, t) : null;
  const snorkel =
    site.snorkelSuitable === true
      ? t("site.page.snorkelSuitable")
      : site.snorkelSuitable === false
        ? t("site.page.snorkelNotSuitable")
        : null;
  const bottomTime = site.expectedBottomTimeMinutes
    ? t("site.page.expectedBottomTime", { minutes: site.expectedBottomTimeMinutes })
    : null;
  const reqList = tripRequirementList(t, site, locale);
  const requirements = reqList ? t("site.page.requirements", { list: reqList }) : null;

  return [site.locationName, depth, difficulty, bottomTime, snorkel, requirements].filter(
    (fact): fact is string => fact !== null,
  );
}

function SitePhotos({ imageUrls }: { imageUrls: string[] }) {
  const [cover = null, ...gallery] = imageUrls;
  if (cover && gallery.length === 1) {
    return (
      <div className="grid gap-3 sm:grid-cols-3">
        <StoredPhoto
          src={cover}
          alt=""
          className="aspect-[3/2] w-full rounded-panel sm:col-span-2 sm:aspect-auto sm:h-full"
          sizes="(min-width: 896px) 35rem, (min-width: 640px) 62vw, 100vw"
          priority
        />
        <StoredPhoto
          src={gallery[0] ?? cover}
          alt=""
          className="aspect-[3/2] w-full rounded-panel sm:aspect-[4/5]"
          sizes="(min-width: 896px) 17rem, (min-width: 640px) 30vw, 100vw"
        />
      </div>
    );
  }
  return (
    <>
      {cover ? (
        <StoredPhoto
          src={cover}
          alt=""
          className="aspect-[3/2] w-full rounded-panel sm:aspect-[5/2]"
          sizes="(min-width: 896px) 56rem, 100vw"
          priority
        />
      ) : null}
      {gallery.length > 0 ? (
        <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {gallery.map((url) => (
            <li key={url}>
              <StoredPhoto
                src={url}
                alt=""
                className="aspect-[4/3] w-full rounded-inset"
                sizes="(min-width: 896px) 17rem, (min-width: 640px) 30vw, 45vw"
              />
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function SiteDepartures({
  departures,
  shop,
  locale,
  t,
}: {
  departures: Awaited<ReturnType<typeof listUpcomingDeparturesForSite>>;
  shop: Resolved["shop"];
  locale: DiverLocale;
  t: DiverTranslator;
}) {
  return (
    <section id="departures" className="mt-6 scroll-mt-8">
      <GroupLabel as="h2">{t("site.page.departuresHeading")}</GroupLabel>
      {departures.length === 0 ? (
        <EmptyState
          className="mt-3"
          titleAs="h3"
          title={t("site.page.noDepartures")}
          action={
            <Link
              href={publicSchedulePath(shop.slug)}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {t("common.backToSchedule")}
            </Link>
          }
        />
      ) : (
        <ul className="mt-2">
          {departures.map((departure) => {
            const seats = capacityLabel(departure);
            return (
              <LedgerRow
                key={departure.id}
                href={publicTripPath(shop.slug, departure.id)}
                linkLabel={departure.title}
                trailing={
                  <span className="text-sm text-muted tabular-nums">
                    {seats.kind === "full"
                      ? t("fallback.full")
                      : t("fallback.spotsLeft", { count: seats.remaining })}
                  </span>
                }
              >
                <span className="block break-words text-sm font-medium">{departure.title}</span>
                <span className="block text-sm text-muted tabular-nums">
                  {formatShortDate(departure.startsAt, locale, shop.timezone)}
                </span>
                <span className="block text-sm text-muted tabular-nums">
                  {formatTimeRange(departure.startsAt, departure.endsAt, locale, shop.timezone)}
                </span>
              </LedgerRow>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** **One dive site, as the shop already wrote it** (N-48). */
export default async function DiveSitePage({
  params,
}: {
  params: Promise<{ shopSlug: string; siteSlug: string }>;
}) {
  await connection(); // "next departures" is live data — render per request
  const { shopSlug, siteSlug } = await params;
  const resolved = await resolveSite(shopSlug, siteSlug);
  if (!resolved) notFound();
  const { db, shop, site: siteRow } = resolved;
  const { locale, t } = await requestTranslator(shop.defaultLocale);
  const fields = ["description", "marineLifeDescription"] as const;
  // The shop's own Spanish briefing for a reader in Spanish (`shop-translate`),
  // read alongside the briefing extras and departures, which need only the id.
  const [site, extras, departures] = await Promise.all([
    withTranslatedFields(db, { shop, locale, kind: "dive_site", row: siteRow, fields }),
    listDiveSiteBriefingExtras(db, shop.id, [siteRow.id]),
    listUpcomingDeparturesForSite(db, shop.id, siteRow.id),
  ]);
  // One "briefing", for one site and no tank: the beats read the place and its field guide, and
  // nothing about a dive (`SiteBriefing`). The species words are DiveDay's, resolved here where the
  // reader's locale is known — never the shop's (ADR 20260813-marine-life-is-diveday-copy).
  const briefings: SiteBriefing[] = [
    {
      diveSite: site,
      creatures: fieldGuideCards(extras.creatures.get(site.id) ?? [], t),
    },
  ];

  const facts = await siteFacts(site, shop, locale, t);

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
      <JsonLd data={diveSitePageJsonLd(shop, site, publicAppUrl())} />
      <ShopPageHeader
        // The eyebrow is the way back up (principle 10's one grammar for up), and the schedule is
        // genuinely this page's parent: a site is a place the board sends boats to.
        eyebrow={t("schedule.title")}
        title={site.name}
        description={site.description ?? undefined}
        meta={
          facts.length > 0 ? <p className="text-sm text-muted">{facts.join(" · ")}</p> : undefined
        }
        // The page's one act, above the fold. One control, not a second copy of the list: it lands
        // on the same rows, which stay where the pitch-then-ask grammar puts them (ADR
        // 20260827-the-divers-thread, decision 2).
        actions={
          departures.length > 0 ? (
            <Link href="#departures" className={buttonClass({ variant: "primary" })}>
              {t("site.page.jumpToDepartures")}
            </Link>
          ) : undefined
        }
      />
      <SitePhotos imageUrls={site.imageUrls} />
      <TripRoutes briefings={briefings} locale={locale} />
      <TripSiteNotes briefings={briefings} locale={locale} />
      <TripLookFor briefings={briefings} locale={locale} />

      <SiteDepartures departures={departures} shop={shop} locale={locale} t={t} />
    </main>
  );
}
