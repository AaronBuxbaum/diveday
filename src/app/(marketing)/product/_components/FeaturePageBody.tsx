import { cacheLife } from "next/cache";
import { ClosingCta } from "@/app/_components/FunnelCtas";
import { JsonLd } from "@/components/JsonLd";
import { MarketingReveal } from "@/components/MarketingReveal";
import { planCopyParams } from "@/features/money/billing";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import {
  type FeaturePageKey,
  type FeaturePageSlug,
  getFeaturePage,
} from "@/lib/public-site/feature-pages";
import { marketingFee } from "@/lib/public-site/marketing";
import { featureSource } from "@/lib/reports/funnel";
import {
  FeatureHero,
  FeatureIncluded,
  FeatureQuestions,
  FeatureRelated,
  FeatureSteps,
} from "./FeaturePageSections";

/**
 * The feature page's sentences that state the plan's terms, for the configured offer (ADR
 * 20261108-configured-pricing).
 */
function featureArmCopy(t: DiverTranslator, key: FeaturePageKey, offer: PlanTerms, locale: string) {
  const params = planCopyParams(offer, locale);
  const own = {
    note3: t(`marketing.featurePages.${key}.note3`),
    faq1A: t(`marketing.featurePages.${key}.faq1A`),
  };
  if (offer.plan !== "percent_of_volume" || key !== "payments") return own;
  return {
    note3: t("marketing.featureChrome.percentArm.paymentsNote3", params),
    faq1A: t("marketing.featureChrome.percentArm.paymentsFaq1A", {
      fee: t(marketingFee.summaryKey, params),
    }),
  };
}

/**
 * **One feature page**, the same six parts for all twelve (H-20261005-public-pages-sell): what the
 * shop gets, with the screen that does it and the builder's notes under it; how it works in three
 * steps; everything in it; the questions shops ask; the close; and last the pages a reader asks
 * about next.
 */
export async function FeaturePageBody({
  slug,
  locale,
  offer,
}: {
  slug: FeaturePageSlug;
  locale: DiverLocale;
  /** The configured offer and its numbers (ADR 20261108-configured-pricing). */
  offer: PlanTerms;
}) {
  "use cache";
  cacheLife("max");
  const page = getFeaturePage(slug);
  if (!page) return null;
  const t = diverTranslator(locale);
  const key = page.key;
  const copy = featureArmCopy(t, key, offer, locale);
  const notes = [
    t(`marketing.featurePages.${key}.note1`),
    t(`marketing.featurePages.${key}.note2`),
    copy.note3,
  ];
  const steps = [
    {
      title: t(`marketing.featurePages.${key}.step1Title`),
      body: t(`marketing.featurePages.${key}.step1Body`),
    },
    {
      title: t(`marketing.featurePages.${key}.step2Title`),
      body: t(`marketing.featurePages.${key}.step2Body`),
    },
    {
      title: t(`marketing.featurePages.${key}.step3Title`),
      body: t(`marketing.featurePages.${key}.step3Body`),
    },
  ];
  const questions = [
    { q: t(`marketing.featurePages.${key}.faq1Q`), a: copy.faq1A },
    { q: t(`marketing.featurePages.${key}.faq2Q`), a: t(`marketing.featurePages.${key}.faq2A`) },
    { q: t(`marketing.featurePages.${key}.faq3Q`), a: t(`marketing.featurePages.${key}.faq3A`) },
  ];

  return (
    <main className="flex-1">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: questions.map(({ q, a }) => ({
            "@type": "Question",
            name: q,
            acceptedAnswer: { "@type": "Answer", text: a },
          })),
        }}
      />

      <FeatureHero page={page} locale={locale} t={t} notes={notes} />

      <FeatureSteps slug={page.slug} steps={steps} locale={locale} t={t} />

      <FeatureIncluded featureKey={key} t={t} />

      <FeatureQuestions questions={questions} t={t} />

      <MarketingReveal>
        <ClosingCta
          locale={locale}
          source={featureSource(page.slug, "close")}
          title={t(`marketing.featurePages.${key}.closeTitle`)}
          demo={page.demo}
        />
      </MarketingReveal>

      <FeatureRelated page={page} t={t} />
    </main>
  );
}
