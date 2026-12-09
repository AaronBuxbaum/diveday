import { pricingConfig } from "@/features/money/pricing-flags";
import { configuredPricing, type PlanTerms } from "@/lib/money/billing/pricing-plans";

/** The configured offer, shared by every visitor without reading request state. */
export async function requestPricingOffer(): Promise<PlanTerms> {
  return configuredPricing(pricingConfig());
}
