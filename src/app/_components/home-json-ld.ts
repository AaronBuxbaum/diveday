import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { minorToMajor } from "@/lib/money/money";
import type { JsonLdObject } from "@/lib/public-site/structured-data";

/**
 * The home page's `SoftwareApplication` graph, for the configured offer (ADR
 * 20261022-pricing-ab-test). The monthly-only offer’s `Offer` carries its monthly fee as
 * a bare amount, "99" at today's price. The percentage offer’s fee is a share of
 * card money, which an `Offer` price cannot state without reading as the whole
 * price or as free, so its graph carries no `Offer` at all.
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
