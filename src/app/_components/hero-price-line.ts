import { planCopyParams } from "@/features/money/billing";
import type { DiverTranslator } from "@/i18n/messages";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { earlyAccessPrice, marketingFee } from "@/lib/public-site/marketing";

/** The price line under a hero's doors, for the configured offer (ADR 20261108-configured-pricing). */
export function heroPriceLine(t: DiverTranslator, offer: PlanTerms, locale: string): string {
  const params = planCopyParams(offer, locale);
  return offer.plan === "percent_of_volume"
    ? t(marketingFee.summaryKey, params)
    : t("marketing.home.heroPriceLine", {
        price: params.price,
        cadence: t(earlyAccessPrice.cadenceKey),
      });
}
