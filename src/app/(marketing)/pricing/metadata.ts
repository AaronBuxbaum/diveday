import type { Metadata } from "next";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { publicPageMetadata } from "@/features/public-site/page-metadata";
import { requestTranslator } from "@/i18n/request";

/**
 * The percentage offer (ADR 20261108-configured-pricing) has words of its own: "one flat price" and
 * "no cut of your bookings" are not true of it.
 */
export async function generateMetadata(): Promise<Metadata> {
  const [{ t }, offer] = await Promise.all([requestTranslator(), requestPricingOffer()]);
  const words = offer.basisPoints > 0 ? "metaPercent" : "meta";
  return publicPageMetadata({
    path: "/pricing",
    title: t(`marketing.pricing.${words}.title`),
    description: t(`marketing.pricing.${words}.description`),
    share: {
      title: t(`marketing.pricing.${words}.shareTitle`),
      description: t(`marketing.pricing.${words}.shareDescription`),
    },
  });
}
