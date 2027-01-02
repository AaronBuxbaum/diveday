import type { Metadata } from "next";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { publicPageMetadata } from "@/features/public-site/page-metadata";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";

/**
 * The percentage offer (ADR 20261108-configured-pricing) has words of its own: "one flat price" and
 * "no cut of your bookings" are not true of it.
 */
export async function pricingMetadata(locale: DiverLocale): Promise<Metadata> {
  const t = diverTranslator(locale);
  const offer = await requestPricingOffer();
  const words = offer.basisPoints > 0 ? "metaPercent" : "meta";
  return publicPageMetadata({
    locale,
    path: "/pricing",
    title: t(`marketing.pricing.${words}.title`),
    description: t(`marketing.pricing.${words}.description`),
    share: {
      title: t(`marketing.pricing.${words}.shareTitle`),
      description: t(`marketing.pricing.${words}.shareDescription`),
    },
  });
}
