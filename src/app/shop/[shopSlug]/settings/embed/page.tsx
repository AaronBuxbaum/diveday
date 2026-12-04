import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { requireShopSurface } from "@/features/accounts/session";
import {
  canPersonManageShopSettings,
  getEmbedSettingsPage,
} from "@/features/shop-setup/embed-settings-page";
import { localeEndonym } from "@/i18n/language-labels";
import { requestLocale } from "@/i18n/request";
import { DIVER_LOCALES } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { publicAppUrl } from "@/lib/messages/notifications";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import {
  EMBED_KINDS,
  type EmbedKind,
  PLATFORMS,
  type Platform,
} from "@/lib/public-site/embed-snippets";
import { WEBSITE_LEDGER_ID } from "@/lib/public-site/migration-guides";
import { publicSchedulePath } from "@/lib/public-site/public-routes";
import {
  brandDisplayFontFamily,
  DIVEDAY_BRAND_COLOR,
  isBrandDisplayFontCode,
} from "@/lib/shop-setup/brand";
import { nowDate } from "@/lib/time/clock";
import { formatDayParts, formatTime } from "@/lib/time/format";
import { settingsPaneClass } from "../_components/settings-pane";
import { EmbedGenerator, type EmbedGeneratorCopy } from "./EmbedGenerator";

export const instant = true;

export const metadata: Metadata = { title: "Website embed — DiveDay" };

/**
 * Settings → Website embed: the embed catalogue's generator (Harbor — ADR
 * 20260901-diveday-reimagined, decision 2). This page reads what the generator
 * needs — the origin, the departures a shop can pin, the languages DiveDay
 * speaks — and hands it every word; the composing happens in the browser so a
 * choice updates the snippet and the preview with no round trip.
 */
export default async function EmbedSettingsPage({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}) {
  const { shopSlug } = await params;
  const { shop, db } = await requireShopSurface(shopSlug, {
    allow: canPersonManageShopSettings,
    refusal: { notice: "settings-not-authorized" },
  });
  // Switched off on the Features page: no snippets, and no error either.
  if (!shop.embedsEnabled) redirect(`/shop/${shopSlug}/settings/features#embeds`);
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const origin = publicAppUrl();
  const header = (
    <ShopPageHeader
      eyebrow={t("settings.main.eyebrow")}
      title={t("settings.embed.title")}
      description={origin ? t("settings.embed.description") : undefined}
      descriptionIsCaption
    />
  );
  if (!origin) {
    return (
      <main className={settingsPaneClass()}>
        {header}
        <p className="rounded-lg bg-warning-tint px-4 py-3 text-sm font-medium text-warning-strong">
          {t("settings.embed.notConfigured", { email: SUPPORT_EMAIL })}
        </p>
      </main>
    );
  }
  const { trips, courses } = await getEmbedSettingsPage(db, shop.id, nowDate());
  const tripChoices = trips.map((trip) => {
    const parts = formatDayParts(trip.startsAt, locale, shop.timezone);
    return {
      id: trip.id,
      label: `${parts.weekday} ${parts.day} ${parts.month} · ${formatTime(trip.startsAt, locale, shop.timezone)} — ${trip.title}`,
    };
  });
  // The courses widget can frame one course (issue #1284). Active only, and in
  // the roster's progression order rather than alphabetically — the same order
  // `listActiveCourses` gives every other surface, so a shop picking "Open
  // Water" finds it where it always is.
  const courseChoices = courses.map((course) => ({
    id: course.slug,
    label: course.title,
  }));
  const kinds = Object.fromEntries(
    EMBED_KINDS.map((kind) => [kind, t(`settings.embed.kinds.${kind}.name`)]),
  ) as Record<EmbedKind, string>;
  const kindHints = Object.fromEntries(
    EMBED_KINDS.map((kind) => [kind, t(`settings.embed.kinds.${kind}.hint`)]),
  ) as Record<EmbedKind, string>;
  const platforms = Object.fromEntries(
    PLATFORMS.map((p) => [p, t(`settings.embed.platforms.${p}.name`)]),
  ) as Record<Platform, string>;
  const platformNotes = Object.fromEntries(
    PLATFORMS.map((p) => [p, t(`settings.embed.platforms.${p}.note`)]),
  ) as Record<Platform, string>;
  const copy: EmbedGeneratorCopy = {
    what: t("settings.embed.what"),
    moreFormats: t("settings.embed.moreFormats"),
    sharingFormats: t("settings.embed.sharingFormats"),
    showRequired: t("settings.embed.showRequired"),
    kinds,
    kindHints,
    shows: t("settings.embed.shows"),
    showEverything: t("settings.embed.showEverything"),
    showDeparture: t("settings.embed.showDeparture"),
    showAllCourses: t("settings.embed.showAllCourses"),
    look: t("settings.embed.look"),
    lookSite: t("settings.embed.lookSite"),
    lookLight: t("settings.embed.lookLight"),
    lookNote: t("settings.embed.lookNote"),
    language: t("settings.embed.language"),
    languageAuto: t("settings.embed.languageAuto"),
    languages: Object.fromEntries(DIVER_LOCALES.map((l) => [l, localeEndonym(l)])),
    preview: t("settings.embed.preview"),
    openPreview: t("settings.embed.openPreview"),
    platform: t("settings.embed.platform"),
    platforms,
    platformNotes,
    snippet: t("settings.embed.snippet"),
    code: t("settings.embed.code"),
    buttonText: t("settings.embed.bookButton.buttonText"),
    partnerName: t("settings.embed.partnerName"),
    optional: t("settings.main.optionalHint"),
    partnerPlaceholder: t("settings.embed.partnerPlaceholder"),
    partnerLink: t("settings.embed.partnerLink"),
    partnerLinkField: t("settings.embed.partnerLinkField"),
    qrAlt: t("settings.embed.qrAlt"),
    qrDownload: t("settings.embed.qrDownload"),
    copy: t("settings.embed.snippetField.copy"),
    copied: t("words.did.copied"),
    copyFailed: t("settings.embed.snippetField.failed"),
  };
  const scheduleUrl = `${origin}${publicSchedulePath(shop.slug)}`;
  return (
    <main className={settingsPaneClass()}>
      {header}
      <EmbedGenerator
        origin={origin}
        shopSlug={shop.slug}
        kinds={EMBED_KINDS.filter(
          (kind) =>
            (kind !== "reviews" || shop.reviewsEnabled) &&
            (kind !== "partner" || shop.partnerLinksEnabled),
        )}
        trips={tripChoices}
        courses={courseChoices}
        locales={DIVER_LOCALES}
        previewHost={{
          brand: shop.brandColor ?? DIVEDAY_BRAND_COLOR,
          font: isBrandDisplayFontCode(shop.brandDisplayFont)
            ? brandDisplayFontFamily(shop.brandDisplayFont)
            : null,
        }}
        copy={copy}
      />
      <p className="mt-6 text-sm text-muted">
        {t.rich("settings.embed.footer", {
          link: (chunks) => (
            <a href={scheduleUrl} target="_blank" rel="noopener" className="text-primary underline">
              {chunks}
            </a>
          ),
        })}
      </p>
      {/* The board's "Coming from FareHarbor" line: each widget FareHarbor
          sells has its equivalent here, and the guide is where the mapping
          is written out. */}
      <p className="mt-2 text-sm text-muted">
        {t.rich("settings.embed.fromFareharbor", {
          link: (chunks) => (
            <a
              href={`/switching/fareharbor#${WEBSITE_LEDGER_ID}`}
              className="text-primary underline"
            >
              {chunks}
            </a>
          ),
        })}
      </p>
    </main>
  );
}
