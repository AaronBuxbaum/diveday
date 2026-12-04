import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { Suspense } from "react";
import { LegalDocument, LegalSection, LegalTermList } from "@/components/LegalDocument";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { proseLinkClass } from "@/components/ui/button";
import { planCopyParams } from "@/features/money/billing";
import { pricingConfig } from "@/features/money/pricing-flags";
import {
  COMPANY_GOVERNING_LAW,
  COMPANY_LEGAL_NAME,
  COMPANY_POSTAL_ADDRESS,
} from "@/features/public-site/company-identity";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import { type PlanTerms, termsFor } from "@/lib/money/billing/pricing-plans";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import { openGraphSite } from "@/lib/public-site/site-metadata";

// `instant = true` — see the note on `/privacy`, and ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Terms of use — DiveDay",
  description:
    "How DiveDay is meant to be used, what we promise and what we deliberately do not, whose data it is, and what happens when a shop wants to leave.",
  alternates: { canonical: "/terms" },
  openGraph: {
    // Site-level fields only, no marketing card — same reasoning as `/privacy`.
    ...openGraphSite,
    title: "Terms of use",
    description: "What we owe each other.",
    url: "/terms",
  },
  twitter: {
    card: "summary",
    title: "Terms of use",
    description: "What we owe each other.",
  },
};

/**
 * The terms page, published 2026-08-14 alongside `/privacy`
 * (FU-20260812-no-privacy-or-terms-page).
 *
 * Written under the same two constraints as its sibling, for the same reasons:
 * **the operating company is named once, in the contact section** (Aaron,
 * 2026-11-11; `src/features/public-site/company-identity.ts`), with Massachusetts law as confirmed on #4323.
 * Every promise is one the
 * product already keeps. That second rule is why the "what we do not promise"
 * section exists and says there is no uptime guarantee — printing an SLA
 * before there is a track record to back it would be exactly the unprovable
 * claim `docs/product/marketing.md` forbids, and conceding it loudly is worth
 * more than asserting it.
 *
 * The flat price is **not** restated here. H-20260724-public-founding-shop-price requires one source for that
 * number, which is `earlyAccessPrice` (`src/lib/public-site/marketing.ts`) rendered on
 * `/pricing`; this page points there instead. A terms page quoting a stale
 * figure is a worse problem than a terms page that does not quote one.
 *
 * The percent plan's clause (#2947, ADR 20261022-pricing-ab-test) does quote
 * the public rate when one is configured. Other percentage agreements keep
 * their agreed rates rather than inheriting a later public offer.
 * It also covers a shop’s agreed percentage deal when the public offer is monthly-only.
 *
 * Linked from the marketing footer, which carries both legal pages, and from
 * nowhere else — not the marketing nav, not `/onboard`. See the note on
 * `/privacy` for which half of the owner's 2026-08-14 call that leaves
 * standing, and why the remaining gaps are deliberate.
 */
export default async function TermsPage() {
  const locale = await requestLocale();
  const percentPlan = termsFor("percent_of_volume", pricingConfig());
  return (
    <div className="flex flex-1 flex-col">
      <TermsBody locale={locale} percentPlan={percentPlan} />
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

/**
 * Cached per negotiated locale and per percent-plan numbers, so a changed
 * `PRICING_*` value is a new cache entry. No session-scoped content.
 */
async function TermsBody({ locale, percentPlan }: { locale: DiverLocale; percentPlan: PlanTerms }) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);
  const p = (key: string) => t(`marketing.terms.${key}` as Parameters<typeof t>[0]);
  const percent = (key: string) =>
    t(
      `marketing.terms.percentPlan.${key}` as Parameters<typeof t>[0],
      planCopyParams(percentPlan, locale),
    );

  return (
    <LegalDocument
      eyebrow={p("eyebrow")}
      title={p("title")}
      updated={p("updated")}
      intro={p("intro")}
    >
      <LegalSection heading={p("what.heading")}>
        <p>{p("what.body")}</p>
      </LegalSection>

      <LegalSection heading={p("account.heading")}>
        <LegalTermList
          items={[
            { term: p("account.accurateTerm"), body: p("account.accurateBody") },
            { term: p("account.legalTerm"), body: p("account.legalBody") },
            { term: p("account.accessTerm"), body: p("account.accessBody") },
          ]}
        />
      </LegalSection>

      <LegalSection heading={p("payments.heading")}>
        <p>{p("payments.body")}</p>
      </LegalSection>

      <LegalSection heading={p("percentPlan.heading")}>
        <p>{p("percentPlan.intro")}</p>
        <LegalTermList
          items={[
            {
              term: percent("feeTerm"),
              body:
                percentPlan.basisPoints > 0 ? percent("feeBody") : p("percentPlan.feeBodyAgreed"),
            },
            { term: percent("countsTerm"), body: percent("countsBody") },
            { term: percent("refundsTerm"), body: percent("refundsBody") },
            { term: percent("statementTerm"), body: percent("statementBody") },
            { term: percent("whoPaysTerm"), body: percent("whoPaysBody") },
            { term: percent("noticeTerm"), body: percent("noticeBody") },
          ]}
        />
      </LegalSection>

      <LegalSection heading={p("data.heading")}>
        <p>{p("data.body")}</p>
      </LegalSection>

      <LegalSection heading={p("availability.heading")}>
        <p>{p("availability.body")}</p>
      </LegalSection>

      <LegalSection heading={p("acceptable.heading")}>
        <p>{p("acceptable.body")}</p>
      </LegalSection>

      <LegalSection heading={p("ending.heading")}>
        <p>{p("ending.body")}</p>
      </LegalSection>

      <LegalSection heading={p("changes.heading")}>
        <p>{p("changes.body")}</p>
      </LegalSection>

      <LegalSection heading={p("contact.heading")}>
        {/* The one action on the page, so it is a real mailto rather than an
            address a reader has to select and copy. `t.rich` because the link
            has to wrap the address *inside* the sentence — the address itself
            stays `SUPPORT_EMAIL` (src/lib/platform/platform-mail.ts) rather than being
            typed into two locale bundles where it could drift. */}
        <p>
          {t.rich("marketing.terms.contact.body", {
            address: SUPPORT_EMAIL,
            email: (chunks) => (
              <a className={proseLinkClass} href={`mailto:${SUPPORT_EMAIL}`}>
                {chunks}
              </a>
            ),
          })}
        </p>
        <p>
          {t("marketing.terms.contact.operator", {
            company: COMPANY_LEGAL_NAME,
            postalAddress: COMPANY_POSTAL_ADDRESS,
            governingLaw: COMPANY_GOVERNING_LAW,
          })}
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
