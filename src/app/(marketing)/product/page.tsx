import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { Suspense } from "react";
import { Eyebrow } from "@/app/_components/Eyebrow";
import { ClosingCta, FunnelCtas } from "@/app/_components/FunnelCtas";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { MarketingSectionMotion } from "@/components/MarketingReveal";
import { FrontDeskReadinessFallback } from "@/components/MarketingScreenFallbacks";
import { FeatureDirectory, MarketingMockup } from "@/components/MarketingSections";
import { DISPLAY_TITLE_CLASS } from "@/components/ui/typography";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { publicPageMetadata } from "@/features/public-site/page-metadata";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale, requestTranslator } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { OneListBand } from "./_components/OneListBand";

// `instant = true`: navigating here paints immediately. See ADR 20260804-instant-navigation.
export const instant = true;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await requestTranslator();
  return publicPageMetadata({
    path: "/product",
    title: t("marketing.product.meta.title"),
    description: t("marketing.product.meta.description"),
    share: {
      title: t("marketing.product.meta.shareTitle"),
      description: t("marketing.product.meta.shareDescription"),
    },
  });
}

/**
 * The body renders **once**, in the reader's own language. The `<Suspense>` fallback is this
 * segment's `loading.tsx` skeleton, never the English body: a replaced subtree carries no DOM state
 * over, so a tap on the chapter strip would scroll to a heading in a subtree about to be thrown
 * away (ADR 20260804-instant-navigation: a fallback holds shape, never interaction).
 */
export default async function ProductPage() {
  const [locale, offer] = await Promise.all([requestLocale(), requestPricingOffer()]);
  return (
    <div className="flex flex-1 flex-col">
      <ProductBody locale={locale} offer={offer} />
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

/** Cached per negotiated locale (DIVER_LOCALES — two entries) and pricing offer — no session-scoped content. */
async function ProductBody({ locale, offer }: { locale: DiverLocale; offer: PlanTerms }) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);

  return (
    <main className="flex-1">
      <MarketingSectionMotion />
      <section>
        <div className="mx-auto max-w-6xl px-6 pt-8 pb-10 lg:pt-16">
          <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-12">
            <div>
              <Eyebrow>{t("marketing.product.eyebrow")}</Eyebrow>
              <h1 className={`mt-4 max-w-4xl ${DISPLAY_TITLE_CLASS} sm:text-6xl`}>
                {t("marketing.product.heroTitle")}
              </h1>
              <p className="mt-4 max-w-2xl text-lg leading-8 text-muted">
                {t("marketing.product.heroDescription")}
              </p>
              <FunnelCtas
                locale={locale}
                source="product"
                hero
                footnotes={{ offer }}
                className="mt-6"
              />
            </div>
            <MarketingMockup
              label={t("marketing.home.steps.check.mockupLabel")}
              className="w-full max-w-xl justify-self-center lg:justify-self-end"
            >
              <FrontDeskReadinessFallback locale={locale} />
            </MarketingMockup>
          </div>
        </div>
      </section>

      <OneListBand t={t} />

      <section
        id="full-list"
        className="mx-auto max-w-6xl scroll-mt-10 px-6 pt-14 pb-20 lg:pt-20 lg:pb-24"
      >
        <FeatureDirectory locale={locale} headingLevel="h2" lines />
      </section>

      <ClosingCta locale={locale} source="product" title={t("marketing.product.closingTitle")} />
    </main>
  );
}
