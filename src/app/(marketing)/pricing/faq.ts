import { planCopyParams, planMoney, planPercent } from "@/features/money/billing";
import type { DiverTranslator } from "@/i18n/messages";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import { continuityPromise, earlyAccessPrice } from "@/lib/public-site/marketing";

/**
 * The pricing card's figure and cadence for an offer (ADR
 * 20261022-pricing-ab-test): the monthly-only offer’s canonical price and cadence, or
 * the percentage offer’s rate with its base-fee line. Beside the page for the
 * same baseline reason as the FAQ.
 */
export function offerFigure(t: DiverTranslator, offer: PlanTerms, locale: string) {
  const params = planCopyParams(offer, locale);
  if (offer.plan !== "percent_of_volume") {
    return {
      params,
      figure: planMoney(offer.monthlyCents, locale),
      cadence: t(earlyAccessPrice.cadenceKey),
    };
  }
  return {
    params,
    figure: planPercent(offer.basisPoints, locale),
    cadence: t("marketing.pricing.percentArm.cadence", params),
  };
}

export type PricingFaqRow = {
  question: string;
  answer: string;
  link?: { href: string; label: string };
};

/**
 * The /pricing FAQ rows, in order. Kept beside the page so the route file
 * stays under its page-length baseline; the page renders these and feeds
 * them to the FAQPage JSON-LD. `competitors` is the registry-derived list.
 */
export function pricingFaq(
  t: DiverTranslator,
  competitors: string,
  offer: PlanTerms,
  locale: string,
): readonly PricingFaqRow[] {
  // The percentage offer explains recorded collections, including cash and
  // external payments (ADR 20261110-recorded-collections-own-billing).
  const percentRow: PricingFaqRow[] =
    offer.plan === "percent_of_volume"
      ? [
          {
            question: t(
              "marketing.pricing.percentArm.whatCountsQuestion",
              planCopyParams(offer, locale),
            ),
            answer: t("marketing.pricing.percentArm.whatCountsAnswer"),
          },
        ]
      : [];
  // `link` is one optional pair, not two independent optional fields: a row
  // carrying an href with no label (or the reverse) would render no door at
  // all, silently and with nothing to typecheck against.
  return [
    {
      question: t("marketing.pricing.faq.billing.question"),
      answer: t("marketing.pricing.faq.billing.answer"),
    },
    ...percentRow,
    ...(["shopSize", "diverApp", "printedManifest", "devices", "currency"] as const).map((key) => ({
      question: t(`marketing.pricing.faq.${key}.question`),
      answer: t(`marketing.pricing.faq.${key}.answer`),
    })),
    {
      // The per-seat fear, answered where the flat price raises it: the
      // number above is per *location*, and the roles it covers are the six
      // in src/lib/accounts/authz.ts's STAFF_ROLES. Divers never authenticate at all —
      // they book on the public shop pages and reach their own trip through a
      // capability link, so a growing customer list is not a growing bill
      // either.
      question: t("marketing.pricing.faq.crewSize.question"),
      answer: t("marketing.pricing.faq.crewSize.answer"),
    },
    {
      // Setup as it is: one request through the Get set up form, and a person creates the shop
      // and the owner's login (ADR 20260925-shops-are-set-up-by-hand). The importer's preview
      // belongs to the `switching` row; this is the time question, so it ends on time.
      question: t("marketing.pricing.faq.setupTime.question"),
      answer: t("marketing.pricing.faq.setupTime.answer"),
    },
    {
      // The vendor-death objection, answered beside the export it rests on:
      // the shared continuity promise (`continuityPromise`), an authorized
      // service commitment whose words are the product owner's (H-20261007-continuity-promise).
      question: t("marketing.pricing.faq.shutdown.question"),
      answer: t(continuityPromise.claimKey),
    },
    {
      question: t("marketing.pricing.faq.switching.question"),
      answer: t("marketing.pricing.faq.switching.answer", { competitors }),
      // The one row whose answer is a door as much as a sentence: the guides
      // it names live at /switching, and without this link the footer is the
      // only path to them from here.
      link: { href: "/switching", label: t("marketing.pricing.faq.switching.guidesLink") },
    },
    {
      question: t("marketing.pricing.faq.agency.question"),
      answer: t("marketing.pricing.faq.agency.answer"),
    },
    {
      question: t("marketing.pricing.faq.pos.question"),
      answer: t("marketing.pricing.faq.pos.answer"),
    },
    {
      question: t("marketing.pricing.faq.whyFounding.question"),
      answer: t("marketing.pricing.faq.whyFounding.answer"),
    },
    {
      question: t("marketing.pricing.faq.multipleLocations.question"),
      answer: t("marketing.pricing.faq.multipleLocations.answer", { email: SUPPORT_EMAIL }),
    },
  ];
}
