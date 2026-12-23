import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { Suspense } from "react";
import { LegalDocument, LegalList, LegalSection, LegalTermList } from "@/components/LegalDocument";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { proseLinkClass } from "@/components/ui/button";
import {
  COMPANY_GOVERNING_LAW,
  COMPANY_LEGAL_NAME,
  COMPANY_POSTAL_ADDRESS,
} from "@/features/public-site/company-identity";
import { publicPageMetadata } from "@/features/public-site/page-metadata";
import type { DiverMessageKeyUnder } from "@/i18n/messages";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale, requestTranslator } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";

// `instant = true`: navigating here paints immediately, with this segment's `loading.tsx` standing
// in while the request-scoped locale read streams. See ADR 20260804-instant-navigation.
export const instant = true;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await requestTranslator();
  return publicPageMetadata({
    path: "/privacy",
    title: t("marketing.privacy.meta.title"),
    description: t("marketing.privacy.meta.description"),
    share: {
      title: t("marketing.privacy.meta.shareTitle"),
      description: t("marketing.privacy.meta.shareDescription"),
    },
    card: "summary",
  });
}

/**
 * The data-handling page.
 *
 * ## Why it exists at all
 *
 * DiveDay stores signed waivers, medical answers and certification evidence
 * belonging to *other people's* customers, and until this page there was not
 * one sentence anywhere on the site about what happens to any of it. The whole
 * positioning is safe custodianship — the export ZIP, the shop's own Stripe
 * account, the append-only roll call — and the one question a careful buyer
 * asks had no answer (FU-20260812-no-privacy-or-terms-page).
 *
 * ## The rule this page is written under
 *
 * **Only current, verifiable behaviour.** Every claim here is readable off the
 * code: the sub-processors off `src/app/observability-client.tsx` and the
 * notification adapters, the retention windows off `RETENTION_DAYS`
 * (`src/features/records/retention/rules.ts`), the capability-URL redaction off
 * `src/lib/platform/capability-urls.ts`. Nothing is aspirational, and where a policy is
 * genuinely unsettled the page says *that* rather than inventing a number.
 *
 * The operator and Massachusetts governing law are settled.
 * One policy remains deliberately unsettled:
 *
 *  - **No retention period for waivers and medical answers.** H-20260730-evidence-retention-period-deletion is open. The
 *    page states what the system does today (they stay until the shop removes
 *    them) and says the policy is under review, which is true and is the one
 *    honest thing to write. Inventing a number here would pre-empt the decision
 *    in public, which is worse than the silence it replaced.
 *
 * ## Reachable, not promoted
 *
 * `MarketingFooter` links here and to `/terms`, and is the only route to
 * either page from anywhere on the site: a reviewer checks a claim about who
 * processes our mail by looking for the link. Neither the marketing nav nor
 * `/onboard` links them, and the shop-facing footer (`PublicShopFooterSection`)
 * deliberately does not either: that one carries a shop's own phone and email,
 * and DiveDay's legal pages are not a shop's.
 *
 * So the rule to follow is **reachable, not promoted**. Anyone who wants the
 * policy can reach it from the bottom of any marketing page; nothing in the
 * conversion path asks them to read it first. Adding one of those remaining
 * links is a decision, not a tidy-up.
 *
 * Counsel review before the first paid contract and H-20260730-evidence-retention-period-deletion
 * still govern what this page may say, not who may reach it.
 */
export default async function PrivacyPage() {
  const locale = await requestLocale();
  return (
    <div className="flex flex-1 flex-col">
      <PrivacyBody locale={locale} />
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

/** Cached per negotiated locale — no session-scoped content anywhere on it. */
async function PrivacyBody({ locale }: { locale: DiverLocale }) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);
  const p = (key: DiverMessageKeyUnder<"marketing.privacy">) => t(`marketing.privacy.${key}`);

  return (
    <LegalDocument
      eyebrow={p("eyebrow")}
      title={p("title")}
      updated={p("updated")}
      intro={p("intro")}
    >
      <LegalSection heading={p("roles.heading")}>
        <LegalTermList
          items={[
            { term: p("roles.shopTerm"), body: p("roles.shopBody") },
            { term: p("roles.diverTerm"), body: p("roles.diverBody") },
          ]}
        />
      </LegalSection>

      <LegalSection heading={p("collect.heading")}>
        <LegalTermList
          items={[
            { term: p("collect.staffTerm"), body: p("collect.staffBody") },
            { term: p("collect.diversTerm"), body: p("collect.diversBody") },
            { term: p("collect.waiversTerm"), body: p("collect.waiversBody") },
            { term: p("collect.paymentsTerm"), body: p("collect.paymentsBody") },
            { term: p("collect.trailsTerm"), body: p("collect.trailsBody") },
            { term: p("collect.textsTerm"), body: p("collect.textsBody") },
            { term: p("collect.devicesTerm"), body: p("collect.devicesBody") },
          ]}
        />
      </LegalSection>

      <LegalSection heading={p("where.heading")}>
        <p>{p("where.body")}</p>
      </LegalSection>

      <LegalSection heading={p("processors.heading")}>
        <p>{p("processors.intro")}</p>
        <LegalTermList
          items={[
            { term: p("processors.stripeTerm"), body: p("processors.stripeBody") },
            { term: p("processors.awsTerm"), body: p("processors.awsBody") },
            { term: p("processors.metaTerm"), body: p("processors.metaBody") },
            { term: p("processors.vercelTerm"), body: p("processors.vercelBody") },
            { term: p("processors.neonTerm"), body: p("processors.neonBody") },
            // Claude, for a shop with its suggestions on (ADR 20261018-claude-assists).
            { term: p("processors.anthropicTerm"), body: p("processors.anthropicBody") },
            // Third parties that are live though none of them is visible from
            // `observability-client.tsx`.
            { term: p("processors.sentryTerm"), body: p("processors.sentryBody") },
            { term: p("processors.pushTerm"), body: p("processors.pushBody") },
          ]}
        />
      </LegalSection>

      <LegalSection heading={p("links.heading")}>
        <p>{p("links.body")}</p>
      </LegalSection>

      {/* The Chrome Web Store listing's privacy URL is this anchor
          (extension/store/listing.md), so the id is part of a published
          address. Every sentence is readable off extension/ and
          src/lib/certifications/agency-check/: what agencyCheckQuery sends, the signed-in
          excerpt in excerpt.js, and the review note a match writes. */}
      <LegalSection id="extension" heading={p("extension.heading")}>
        <p>{p("extension.intro")}</p>
        <LegalTermList
          items={[
            { term: p("extension.sendsTerm"), body: p("extension.sendsBody") },
            { term: p("extension.readsTerm"), body: p("extension.readsBody") },
            { term: p("extension.keepsTerm"), body: p("extension.keepsBody") },
            { term: p("extension.neverTerm"), body: p("extension.neverBody") },
          ]}
        />
      </LegalSection>

      {/* The numbers in this list are `RETENTION_DAYS` (src/features/records/retention/rules.ts)
          rendered as prose. They are stated in years and days rather than
          interpolated from the constant on purpose: a policy sentence reads
          "3 years", not "1095 days", and the two would drift apart in
          translation if the figure were injected. If RETENTION_DAYS changes,
          this copy is part of that change. */}
      <LegalSection heading={p("keep.heading")}>
        <p>{p("keep.intro")}</p>
        <LegalList
          items={[
            p("keep.activity"),
            p("keep.delivery"),
            p("keep.bounces"),
            p("keep.payments"),
            p("keep.webhooks"),
            p("keep.tokens"),
            p("keep.push"),
            p("keep.assists"),
          ]}
        />
        <p>{p("keep.safety")}</p>
        <p>{p("keep.history")}</p>
        <LegalTermList items={[{ term: p("keep.reviewTerm"), body: p("keep.reviewBody") }]} />
      </LegalSection>

      <LegalSection heading={p("out.heading")}>
        <LegalTermList
          items={[
            { term: p("out.exportTerm"), body: p("out.exportBody") },
            { term: p("out.diverCopyTerm"), body: p("out.diverCopyBody") },
            { term: p("out.erasureTerm"), body: p("out.erasureBody") },
          ]}
        />
      </LegalSection>

      <LegalSection heading={p("contact.heading")}>
        <p>
          {t.rich("marketing.privacy.contact.body", {
            address: SUPPORT_EMAIL,
            email: (chunks) => (
              <a className={proseLinkClass} href={`mailto:${SUPPORT_EMAIL}`}>
                {chunks}
              </a>
            ),
          })}
        </p>
        <p>
          {t("marketing.privacy.contact.operator", {
            company: COMPANY_LEGAL_NAME,
            postalAddress: COMPANY_POSTAL_ADDRESS,
            governingLaw: COMPANY_GOVERNING_LAW,
          })}
        </p>
      </LegalSection>

      <LegalSection heading={p("open.heading")}>
        <p>{p("open.body")}</p>
      </LegalSection>
    </LegalDocument>
  );
}
