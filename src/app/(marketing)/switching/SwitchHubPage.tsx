import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { Eyebrow } from "@/app/_components/Eyebrow";
import { ClosingCta } from "@/app/_components/FunnelCtas";
import { MarketingFrame } from "@/app/_components/MarketingFrame";
import { ScreenDoor } from "@/app/_components/ScreenDoor";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { ImportPreviewFallback } from "@/components/MarketingScreenFallbacks";
import { MarginNotes, MarketingMockup } from "@/components/MarketingSections";
import {
  BANNER_TITLE_CLASS,
  DISPLAY_TITLE_CLASS,
  SUB_TITLE_CLASS,
} from "@/components/ui/typography";
import { publicPageMetadata } from "@/features/public-site/page-metadata";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { SWITCH_EMAIL } from "@/lib/platform/platform-mail";
import { MIGRATION_GUIDES } from "@/lib/public-site/migration-guides";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { HubGuideRow } from "./_components/HubGuideRow";
import {
  HUB_CLOSING_ROW_CLASS,
  HUB_HERO_CLASS,
  HUB_LIST_SECTION_CLASS,
  HUB_PREVIEW_BAND_CLASS,
  HUB_PREVIEW_BOX_CLASS,
} from "./_components/hub";

export function switchHubMetadata(locale: DiverLocale): Metadata {
  const t = diverTranslator(locale);
  const competitors = cachedListFormat(locale, { type: "disjunction" }).format(
    MIGRATION_GUIDES.map((guide) => guide.competitor),
  );
  return publicPageMetadata({
    locale,
    path: "/switching",
    title: t("switching.hub.meta.title"),
    description: t("switching.hub.meta.description", { competitors }),
    share: {
      title: t("switching.hub.meta.title"),
      description: t("switching.hub.meta.shareDescription"),
    },
  });
}

export function SwitchHubPage({ locale }: { locale: DiverLocale }) {
  return (
    <MarketingFrame locale={locale}>
      <SwitchHubBody locale={locale} />
    </MarketingFrame>
  );
}

/**
 * Cached per negotiated locale (DIVER_LOCALES — two entries) and configured offer — no
 * session-scoped content.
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
