import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { minorToMajor } from "@/lib/money/money";
import type { JsonLdObject } from "@/lib/public-site/structured-data";

/**
 * The home page's `SoftwareApplication` graph, for the configured offer (ADR
 * 20261108-configured-pricing).
 */
export function homeSoftwareJsonLd(offer: PlanTerms): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "DiveDay",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    description:
      "Dive shop software for bookings, waivers, cert checks, trip prep, and boat manifests.",
    offers:
      offer.plan === "flat_monthly"
        ? {
            "@type": "Offer",
            price: String(minorToMajor(offer.monthlyCents, "usd")),
            priceCurrency: "USD",
          }
        : undefined,
  };
}
