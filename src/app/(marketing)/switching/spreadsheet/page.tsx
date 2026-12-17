import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import { Suspense } from "react";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { SwitchingConcierge } from "@/components/SwitchingConcierge";
import { SwitchingImportCta } from "@/components/SwitchingImportCta";
import { buttonClass } from "@/components/ui/button";
import { DisclosureRow } from "@/components/ui/disclosure";
import { groupLabelClass } from "@/components/ui/group-label";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { sharedLinkCard } from "@/lib/public-site/marketing";
import { GuideProof } from "../_components/GuideProof";
import {
  ClosingCta,
  DividedList,
  GuideContents,
  GuideContext,
  GuideHero,
} from "../_components/guide";
import { ImportPhase, MovePath, MovePhase, ScopePhase } from "../_components/guide-phases";

// `instant = true`: navigating here paints immediately. Every request-scoped
// read sits behind a `<Suspense>` boundary — this segment's `loading.tsx`, or
// one placed inside the page — so the frame lands without waiting on the
// request. `next build` audits the claim. See ADR 20260804-instant-navigation.
export const instant = true;

/**
 * "Coming from a spreadsheet" — the front door for the largest, most under-served pool in the
 * market: shops running the whole day on a spreadsheet (and a clipboard).
 */

export const metadata: Metadata = {
  title: "Move your dive shop off spreadsheets — DiveDay",
  description:
    "Running your dive shop from a spreadsheet? DiveDay reads the sheet you already keep (your divers, their certification records, and their sizes) and adds what a spreadsheet cannot: readiness checked at the dock, the day’s blocker queue, and booking and waivers your divers do themselves.",
  alternates: { canonical: "/switching/spreadsheet" },
  // This page shipped without the Open Graph block every sibling guide carries,
  // so the guide aimed at the largest under-served pool in the market was the
  // one unfurling as a bare URL in exactly the chat groups it is written for.
  openGraph: {
    ...sharedLinkCard,
    title: "Move your dive shop off spreadsheets — DiveDay",
    description:
      "Bring the sheet you already keep (divers, certification records, sizes) and add what a spreadsheet cannot: readiness checked at the dock, the day’s blocker queue, and booking and waivers your divers do themselves.",
    url: "/switching/spreadsheet",
  },
  // `summary_large_image`: the shared link card (`sharedLinkCard`, served from `/link-card`) gives
  // the large card an image to fill it — docs/product/marketing.md, Twitter-card policy.
  twitter: {
    card: "summary_large_image",
    title: "Move your dive shop off spreadsheets — DiveDay",
    description:
      "Bring the sheet you already keep (divers, certification records, sizes) and add what a spreadsheet cannot: readiness checked at the dock, the day’s blocker queue, and booking and waivers your divers do themselves.",
  },
};

/**
 * The body renders **once**, in the reader's own language.
 *
 * The `<Suspense>` fallback is this segment's `loading.tsx` skeleton, never the
 * English guide: React carries no DOM state across a replaced subtree, so a
 * second render swapped in would discard what a reader had done to it (ADR
 * 20260804-instant-navigation: a fallback holds shape, never interaction). The
 * nav keeps its own boundary because it reads the *session* as well as the
 * locale; the body must not wait on that.
 */
export default async function SpreadsheetSwitchPage() {
  const [locale, offer] = await Promise.all([requestLocale(), requestPricingOffer()]);
  const t = diverTranslator(locale);
  return (
    <div className="flex flex-1 flex-col">
      <SpreadsheetBody
        locale={locale}
        offer={offer}
        importCta={<SwitchingImportCta label={t("switching.common.openImportCta")} />}
      />
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

/** The columns the importer recognizes, in the owner's own words. */
const SHEET_COLUMN_GROUPS = [
  {
    key: "identity",
    columns: ["name", "email", "phone", "dateOfBirth", "emergencyContact", "diveInsurance"],
  },
  { key: "certifications", columns: ["certification", "specialty", "nitrox"] },
  { key: "kit", columns: ["rentalSizes", "gearHistory"] },
  { key: "history", columns: ["pastVisits", "waivers", "paymentHistory", "notes"] },
] as const;

/** The four jobs a spreadsheet has no way to hold — this guide's whole wedge. */
const WEDGE_ITEMS = [
  "cardsChecked",
  "blockersOnePlace",
  "diversBookThemselves",
  "manifestHeadCount",
] as const;

/** Cached per negotiated locale (DIVER_LOCALES — two entries). */
async function SpreadsheetBody({
  locale,
  offer,
  importCta,
}: {
  locale: DiverLocale;
  offer: PlanTerms;
  importCta: ReactNode;
}) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);

  return (
    <main className="flex-1">
      <GuideHero
        locale={locale}
        source="switching-spreadsheet"
        offer={offer}
        eyebrow={t("switching.spreadsheet.eyebrow")}
        title={t("switching.spreadsheet.title")}
        lede={t("switching.spreadsheet.heroLede")}
      />

      <GuideContents locale={locale} spreadsheet />

      <GuideProof locale={locale} source="switching-spreadsheet-mid" />

      <GuideContext
        locale={locale}
        paragraphs={[
          t("switching.spreadsheet.wedgeIntro1"),
          t("switching.spreadsheet.wedgeIntro2"),
        ]}
      >
        <DividedList
          items={WEDGE_ITEMS.map((item) => ({
            title: t(`switching.spreadsheet.wedge.${item}.title`),
            detail: t(`switching.spreadsheet.wedge.${item}.body`),
          }))}
        />
      </GuideContext>

      <MovePath locale={locale}>
        <MovePhase
          id="prepare"
          title={t("switching.spreadsheet.columnsTitle")}
          intro={t("switching.spreadsheet.columnsIntro")}
        >
          <div className="mt-6">
            <a
              href="/diveday-diver-import-template.csv"
              download
              className={buttonClass({ variant: "outline" })}
            >
              {t("switching.spreadsheet.downloadTemplate")}
            </a>
          </div>
          <div className="mt-6 border-y border-border">
            <DisclosureRow id="columns" heading={t("switching.common.fieldReference")}>
              <div className="space-y-8">
                {SHEET_COLUMN_GROUPS.map((group) => (
                  <section key={group.key}>
                    <h4 className={groupLabelClass()}>
                      {t(`switching.common.fieldGroups.${group.key}`)}
                    </h4>
                    <ul className="mt-3 divide-y divide-border border-y border-border">
                      {group.columns.map((column) => (
                        <li
                          key={column}
                          className="grid gap-1 py-3 sm:grid-cols-[15rem_1fr] sm:items-baseline sm:gap-4"
                        >
                          <span className="font-medium text-foreground">
                            {t(`switching.spreadsheet.columns.${column}.column`)}
                          </span>
                          <span className="text-sm leading-6 text-muted">
                            {t(`switching.spreadsheet.columns.${column}.detail`)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            </DisclosureRow>
          </div>
        </MovePhase>
        <ScopePhase locale={locale} />
        <ImportPhase locale={locale} importerNote={t("switching.spreadsheet.parallelRunNote")}>
          <Suspense fallback={null}>{importCta}</Suspense>
        </ImportPhase>
      </MovePath>

      <SwitchingConcierge locale={locale} source="switching-spreadsheet-concierge" />

      <ClosingCta
        locale={locale}
        source="switching-spreadsheet-close"
        title={t("switching.spreadsheet.closingTitle")}
        body={t("switching.spreadsheet.closingDescription")}
        backLabel={t("switching.spreadsheet.otherSystems")}
      />
    </main>
  );
}
