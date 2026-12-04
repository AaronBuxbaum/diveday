import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { Suspense } from "react";
import { Eyebrow } from "@/app/_components/Eyebrow";
import { ClosingCta } from "@/app/_components/FunnelCtas";
import { ScreenDoor } from "@/app/_components/ScreenDoor";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { ImportPreviewFallback } from "@/components/MarketingScreenFallbacks";
import { MarginNotes, MarketingMockup } from "@/components/MarketingSections";
import {
  BANNER_TITLE_CLASS,
  DISPLAY_TITLE_CLASS,
  SUB_TITLE_CLASS,
} from "@/components/ui/typography";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { DEFAULT_DIVER_LOCALE, type DiverLocale } from "@/i18n/settings";
import { SWITCH_EMAIL } from "@/lib/platform/platform-mail";
import { sharedLinkCard } from "@/lib/public-site/marketing";
import { MIGRATION_GUIDES } from "@/lib/public-site/migration-guides";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { HubGuideRow } from "./_components/HubGuideRow";
import {
  HUB_CLOSING_ROW_CLASS,
  HUB_HERO_CLASS,
  HUB_LIST_SECTION_CLASS,
  HUB_PREVIEW_BAND_CLASS,
  HUB_PREVIEW_BOX_CLASS,
  SwitchHubBodySkeleton,
} from "./_components/hub";

// `instant = true`: navigating here paints immediately. Every request-scoped
// read sits behind a `<Suspense>` boundary — this segment's `loading.tsx`, or
// one placed inside the page — so the frame lands without waiting on the
// request. `next build` audits the claim. See ADR 20260804-instant-navigation.
export const instant = true;

// Generated from the migration-guides registry, never hand-listed, so a new
// guide can't be silently omitted from this page's own metadata. `metadata`
// is a static export (no `generateMetadata` here), so this stays fixed to the
// default locale — consistent with the rest of this file's un-negotiated
// metadata, and the reason this reaches for the named constant rather than a
// literal (pnpm check:locale bans the literal outright).
const metadataCompetitors = cachedListFormat(DEFAULT_DIVER_LOCALE, {
  type: "disjunction",
}).format(MIGRATION_GUIDES.map((guide) => guide.competitor));

export const metadata: Metadata = {
  title: "Switching guides — DiveDay",
  description: `On a spreadsheet, or leaving ${metadataCompetitors}? Compare the dive-day workflow, what to keep in your current system, and the records you can bring into DiveDay.`,
  alternates: { canonical: "/switching" },
  openGraph: {
    ...sharedLinkCard,
    title: "Switching guides — DiveDay",
    description:
      "Compare the dive-day workflow, what to keep in your current system, and the records you can bring into DiveDay.",
    url: "/switching",
  },
  // `summary_large_image`: the shared link card (`sharedLinkCard`, served from
  // `/link-card`) gives the large card an image to fill it — docs/product/marketing.md,
  // Twitter-card policy. These
  // pages get pasted into shop owners' chat groups more than any other, which
  // is the whole reason the card block is not optional here.
  twitter: {
    card: "summary_large_image",
    title: "Switching guides — DiveDay",
    description:
      "Compare the dive-day workflow, what to keep in your current system, and the records you can bring into DiveDay.",
  },
};

export default function SwitchHubPage() {
  return (
    <div className="flex flex-1 flex-col">
      {/* The body renders **once**, in the reader's own language, behind a
          skeleton — never twice, with an English copy of itself standing in for
          the localized one. That older arrangement bought the instant paint by
          passing the whole body as its own fallback, and the swap that followed
          tore the subtree down and rebuilt it, discarding whatever the visitor
          had already done to it. For an en-US reader both renders are the same
          words, so it was invisible in every screenshot and every
          English-pinned assertion; for an `es-ES` reader it threw away a tap on
          one of the guide rows below, which are this page's whole content
          (FU-20260812-marketing-suspense-swap-discards-interaction, ADR
          20260804-instant-navigation's 2026-08-14 amendment — a fallback holds
          shape, never interaction). A skeleton has nothing to tap, so there is
          nothing to lose; keep it that way. */}
      <Suspense fallback={<SwitchHubBodySkeleton />}>
        <LocalizedSwitchHubBody />
      </Suspense>
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

async function LocalizedSwitchHubBody() {
  const locale = await requestLocale();
  return <SwitchHubBody locale={locale} />;
}

/**
 * Cached per negotiated locale (DIVER_LOCALES — two entries) and configured offer
 * — no session-scoped content.
 *
 * The hub has exactly one job: **help a shop owner recognize themselves.** So
 * the page is a list of names, not a gallery. It used to be six bordered
 * cards in a two-column grid, each ending in its own "Read the guide →" — the
 * same fact printed six times at equal weight (principles.md #9), in a shape
 * that reads as a brochure rather than an index. It is now one hairline-ruled
 * list whose rows are the links themselves (#10, actions ride on their
 * objects), which also lets the list end in the row a reader who found nothing
 * needs: "something else, or nothing at all", with the demo and trial right
 * there. That row absorbed the whole closing CTA band, so the page is four
 * sections instead of five and the escape hatch sits where the search failed
 * rather than two screens below it.
 */
async function SwitchHubBody({ locale }: { locale: DiverLocale }) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);
  const guides = [
    {
      href: "/switching/spreadsheet",
      title: t("switching.hub.spreadsheetTitle"),
      summary: t("switching.hub.spreadsheetDescription"),
    },
    {
      href: "/switching/alongside",
      title: t("switching.hub.alongsideTitle"),
      summary: t("switching.hub.alongsideDescription"),
    },
    ...MIGRATION_GUIDES.map((guide) => ({
      href: `/switching/${guide.slug}`,
      title: t("switching.hub.switchingFrom", { competitor: guide.competitor }),
      summary: t(guide.cardSummary),
    })),
  ];
  return (
    <main className="flex-1">
      <section className={HUB_HERO_CLASS}>
        <Eyebrow>{t("switching.hub.eyebrow")}</Eyebrow>
        <h1 className={`mt-4 ${DISPLAY_TITLE_CLASS} sm:text-5xl`}>{t("switching.hub.title")}</h1>
        <p className="mt-5 max-w-2xl text-lg leading-8 text-muted">
          {t("switching.hub.description")}
        </p>
      </section>

      {/* The index. Whole-row links: the name is what a reader scans for, the
          summary is why they'd stop, and the arrow is the only chrome. */}
      <section className={HUB_LIST_SECTION_CLASS}>
        <ul className="border-t border-border">
          {guides.map((guide) => (
            <HubGuideRow
              key={guide.href}
              href={guide.href}
              title={guide.title}
              summary={guide.summary}
            />
          ))}
        </ul>

        {/* The last row of the same list, for the reader who found nothing in
            it. The pair is the page's close (B15). */}
        <div className={HUB_CLOSING_ROW_CLASS}>
          <a
            href={`mailto:${SWITCH_EMAIL}`}
            className="group -mx-4 flex items-start gap-6 rounded-lg px-4 py-4 transition-colors hover:bg-surface"
          >
            <div className="min-w-0 flex-1">
              <h2 className={`${SUB_TITLE_CLASS} group-hover:text-primary`}>
                {t("switching.hub.dontSeeSystem")}
              </h2>
              <p className="mt-1.5 max-w-xl leading-7 text-muted">
                {t("switching.hub.dontSeeSystemBody", { email: SWITCH_EMAIL })}
              </p>
            </div>
            <DiveDayIcon
              name="arrow-right"
              className="mt-1 size-5 shrink-0 text-muted transition-transform group-hover:translate-x-1 group-hover:text-primary motion-reduce:transition-none"
            />
          </a>
        </div>
      </section>

      {/* "Exactly what comes across" is this page's whole promise, and it used
          to be made only in prose. This is the importer's real preview step in
          miniature — mapped columns, the ignored ones named, the skipped row
          visible — so the promise is shown before it is described.
          Stacked inside the page's own `max-w-4xl` measure rather than beside
          the words at `max-w-7xl`: the wide band started 130px left of every
          other section on the page, and stacking gives the mockup ~200px more
          width than the two-column version it replaced.

          The words under the screen are the builder's notes (docs/design/
          brand.md, "The builder's note"): each names one thing visible in the
          mockup and gives its reason or its limit, and the band ends in one
          door into the demo as the role that uses this screen. The door is
          link-weight, so the band's primary count stays at zero and the
          page's one primary is still the pair above. */}
      {/* `#preview`: every guide's import step links here, so the screen is
          drawn once on the site (visual review 2026-10-24, B14). */}
      <section id="preview" className={`scroll-mt-10 ${HUB_PREVIEW_BAND_CLASS}`}>
        <div className={HUB_PREVIEW_BOX_CLASS}>
          <Eyebrow>{t("switching.hub.previewEyebrow")}</Eyebrow>
          <h2 className={`mt-4 max-w-2xl ${BANNER_TITLE_CLASS} sm:text-4xl`}>
            {t("switching.hub.previewTitle")}
          </h2>
          <MarketingMockup label={t("switching.hub.previewMockupLabel")} className="mt-8">
            <ImportPreviewFallback locale={locale} />
          </MarketingMockup>
          <MarginNotes
            className="mt-8 max-w-2xl"
            notes={[
              t("switching.hub.previewNote1"),
              t("switching.hub.previewNote2"),
              t("switching.hub.previewNote3"),
              t("switching.hub.previewNote4"),
            ]}
          />
          <ScreenDoor
            locale={locale}
            demoRole="owner"
            source="switching-hub-preview"
            label={t("switching.hub.previewDoor")}
          />
        </div>
      </section>

      {/* The owner-authorized concierge offer is the close's support line
          here, not a card above it, so the hub closes once (visual review
          2026-10-24, B15); the guides still carry the shared card. It keeps
          the hub's `max-w-4xl` column, so its heading starts on the same left
          edge as every section above it. */}
      <ClosingCta
        locale={locale}
        source="switching-hub"
        title={t("switching.hub.closingTitle")}
        supportKey="switching.hub.closingSupport"
        measure="column"
      />
    </main>
  );
}
