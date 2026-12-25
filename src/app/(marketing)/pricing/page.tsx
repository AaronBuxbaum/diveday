import { cacheLife } from "next/cache";
import { Suspense } from "react";
import { ClosingCta } from "@/app/_components/FunnelCtas";
import { JsonLd } from "@/components/JsonLd";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { MarketingSectionMotion } from "@/components/MarketingReveal";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { MIGRATION_GUIDES } from "@/lib/public-site/migration-guides";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { PricingExportBand } from "./_components/PricingExportBand";
import {
  PricingCompare,
  PricingFaq,
  PricingHero,
  PricingNotes,
} from "./_components/PricingSections";
import { pricingFaq } from "./faq";

// `instant = true`: navigating here paints immediately. See ADR 20260804-instant-navigation.
export const instant = true;

export { generateMetadata } from "./metadata";

/**
 * The body renders **once**, in the reader's own language — see `ProductPage` for why.
 */
export default async function PricingPage() {
  const [locale, offer] = await Promise.all([requestLocale(), requestPricingOffer()]);
  return (
    <div className="flex flex-1 flex-col">
      <PricingBody locale={locale} offer={offer} />
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

/**
 * Cached per negotiated locale (DIVER_LOCALES — two entries) and per offer:
 * the configured offer and its numbers (ADR 20261108-configured-pricing), so a changed
 * `PRICING_*` value is a new cache entry. No session-scoped content.
 */
async function PricingBody({ locale, offer }: { locale: DiverLocale; offer: PlanTerms }) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);
  // Generated from the migration-guides registry, never hand-listed, so a new
  // guide can't be silently omitted from this answer.
  const competitors = cachedListFormat(locale, { type: "conjunction" }).format(
    MIGRATION_GUIDES.map((guide) => guide.competitor),
  );

  const faq = pricingFaq(t, competitors, offer, locale);

  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };

  return (
    <>
      <JsonLd data={faqJsonLd} />
      <main className="flex-1">
        <MarketingSectionMotion />
        <PricingHero locale={locale} offer={offer} t={t} />
        <PricingCompare locale={locale} offer={offer} t={t} />
        <PricingNotes locale={locale} offer={offer} t={t} />

        <PricingExportBand locale={locale} />

        <PricingFaq faq={faq} t={t} />

        <ClosingCta
          locale={locale}
          source="pricing-close"
          title={t("marketing.pricing.closingTitle")}
        />
      </main>
    </>
  );
}
