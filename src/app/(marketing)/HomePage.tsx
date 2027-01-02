import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import Link from "next/link";
import { DiverDoor } from "@/app/_components/DiverDoor";
import { ClosingCta, FunnelCtas } from "@/app/_components/FunnelCtas";
import { HomeHeroChat } from "@/app/_components/HomeHeroChat";
import { HomeWalkSection } from "@/app/_components/HomeWalkSection";
import { HomeWhyBand } from "@/app/_components/HomeWhyBand";
import { homeSoftwareJsonLd } from "@/app/_components/home-json-ld";
import { MarketingFrame } from "@/app/_components/MarketingFrame";
import { JsonLd } from "@/components/JsonLd";
import { MarketingReveal } from "@/components/MarketingReveal";
import { buttonClass } from "@/components/ui/button";
import { BANNER_TITLE_CLASS } from "@/components/ui/typography";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { publicPageMetadata } from "@/features/public-site/page-metadata";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { midSeasonCutover } from "@/lib/public-site/marketing";
import { switchingHref } from "@/lib/reports/funnel";

export function homeMetadata(locale: DiverLocale): Metadata {
  const t = diverTranslator(locale);
  return publicPageMetadata({
    locale,
    path: "/",
    title: t("marketing.home.meta.title"),
    description: t("marketing.home.meta.description"),
    share: {
      title: t("marketing.home.meta.shareTitle"),
      description: t("marketing.home.meta.shareDescription"),
    },
  });
}

export async function HomePage({ locale }: { locale: DiverLocale }) {
  const offer = await requestPricingOffer();
  return (
    <MarketingFrame locale={locale}>
      <JsonLd data={homeSoftwareJsonLd(offer)} />
      <HomeBody locale={locale} />
    </MarketingFrame>
  );
}

/**
 * The whole home page body, cached per negotiated locale (DIVER_LOCALES — two entries). The page's
 * shape (H-20261005-public-pages-sell): the hero says what DiveDay is and what a shop gets, the
 * steps follow one booking to the boat and home again, then the compact origin account gives the
 * roll call its context.
 */
async function HomeBody({ locale }: { locale: DiverLocale }) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);

  return (
    <main className="flex-1">
      <HomeHero locale={locale} t={t} />
      <HomeWalkSection locale={locale} t={t} />

      <div className="mx-auto w-full max-w-7xl px-6 pb-12">
        <Link
          href="/product#full-list"
          className={buttonClass({ variant: "link", arrow: true, flush: true })}
        >
          {t("marketing.home.featuresLink")}
        </Link>
      </div>

      <HomeWhyBand t={t} />

      <HomeExportBand t={t} />

      {/* The one close (B15): what the shop gets, who reads a request, and
          the pair. Commercial details remain available through Pricing. */}
      <MarketingReveal>
        <ClosingCta locale={locale} source="home-closing" title={t("marketing.home.tryTitle")} />
      </MarketingReveal>
    </main>
  );
}

function HomeHero({ locale, t }: { locale: DiverLocale; t: DiverTranslator }) {
  return (
    <section className="relative overflow-hidden border-b border-border">
      <div className="mx-auto grid w-full max-w-7xl gap-8 px-6 py-8 lg:grid-cols-[1fr_0.9fr] lg:items-center lg:gap-12 lg:py-16">
        <div className="max-w-2xl">
          <h1 className="text-5xl font-semibold tracking-[-0.045em] text-balance sm:text-6xl lg:text-7xl">
            {t("marketing.home.heroTitle")}
          </h1>
          <p className="mt-4 max-w-xl text-lg leading-8 text-muted sm:text-xl">
            {t("marketing.home.heroDescription")}
          </p>
          <FunnelCtas locale={locale} source="home-hero" hero footnotes={{}} className="mt-6" />
          <DiverDoor t={t} />
        </div>
        <HomeHeroChat locale={locale} />
      </div>
    </section>
  );
}

function HomeExportBand({ t }: { t: DiverTranslator }) {
  return (
    <MarketingReveal>
      <section className="mx-auto w-full max-w-7xl px-6 py-20 lg:py-28">
        <h2 className={`max-w-3xl ${BANNER_TITLE_CLASS} sm:text-4xl`}>
          {t("marketing.home.exportTitle")}
        </h2>
        <div className="mt-6 max-w-2xl space-y-5 leading-7 text-muted">
          <p>{t("marketing.home.exportDescription1")}</p>
          <p>{t(midSeasonCutover.claimKey)}</p>
        </div>
        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
          <Link
            href={switchingHref("/switching", "home-records")}
            className={buttonClass({
              variant: "link",
              arrow: true,
              flush: true,
              className: "text-start",
            })}
          >
            {t("marketing.home.guidesLink")}
          </Link>
          <Link
            href={switchingHref("/switching/spreadsheet", "home-records-arriving", "columns")}
            className={buttonClass({
              variant: "link",
              arrow: true,
              flush: true,
              className: "text-start",
            })}
          >
            {t("marketing.home.spreadsheetLink")}
          </Link>
          <Link
            href="/pricing#export"
            className={buttonClass({
              variant: "link",
              arrow: true,
              flush: true,
              className: "text-start",
            })}
          >
            {t("marketing.common.recordsLink")}
          </Link>
        </div>
      </section>
    </MarketingReveal>
  );
}
