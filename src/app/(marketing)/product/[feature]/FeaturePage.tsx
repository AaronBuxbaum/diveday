import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MarketingFrame } from "@/app/_components/MarketingFrame";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { publicPageMetadata } from "@/features/public-site/page-metadata";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import {
  FEATURE_PAGE_SLUGS,
  featurePagePath,
  getFeaturePage,
} from "@/lib/public-site/feature-pages";
import { FeaturePageBody } from "../_components/FeaturePageBody";

// Only the registered pages are routes. `dynamicParams` is not compatible with Cache Components, so
// an unregistered slug is refused in `src/proxy.ts`, which judges the segment against this same
// list before anything streams (`src/features/public-site/public-route-shape.ts`); what this buys
// is the prerendered shell of each page.
export function featureParams() {
  return FEATURE_PAGE_SLUGS.map((feature) => ({ feature }));
}

type FeatureRoute = { locale: DiverLocale; params: Promise<{ feature: string }> };

export async function featureMetadata({ locale, params }: FeatureRoute): Promise<Metadata> {
  const { feature } = await params;
  const page = getFeaturePage(feature);
  if (!page) return { title: "Features — DiveDay" };
  const t = diverTranslator(locale);
  const title = `${t(`marketing.featurePages.${page.key}.metaTitle`)} — DiveDay`;
  const description = t(`marketing.featurePages.${page.key}.metaDescription`);
  return publicPageMetadata({
    locale,
    path: featurePagePath(page.slug),
    title,
    description,
  });
}

export function FeaturePage({ locale, params }: FeatureRoute) {
  return (
    <MarketingFrame locale={locale}>
      <FeatureBody locale={locale} params={params} />
    </MarketingFrame>
  );
}

async function FeatureBody({ locale, params }: FeatureRoute) {
  // The second layer, as on the switching guides: the proxy has already
  // answered an unregistered slug with a real 404 before this streams, and
  // this check is what renders the refusal page if one ever gets through.
  const { feature } = await params;
  const page = getFeaturePage(feature);
  if (!page) notFound();
  return <FeaturePageBody slug={page.slug} locale={locale} offer={await requestPricingOffer()} />;
}
