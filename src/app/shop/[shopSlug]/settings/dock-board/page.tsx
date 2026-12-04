import type { Metadata } from "next";
import { SectionCard } from "@/components/ui/card";
import { requireShopSurface } from "@/features/accounts/session";
import { canPersonManageShopSettings, dockBoardLink } from "@/features/boarding/dock-board";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/clock";
import { formatDateWithYear, formatWeekdayShortTime } from "@/lib/format";
import { publicConditionsPath } from "@/lib/public-routes";
import { SettingsEditorPage } from "../_components/SettingsEditorPage";
import { DockBoardPanel } from "./DockBoardPanel";

export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Dock Board — DiveDay" };

/**
 * **The Dock Board's switch** (glossary): whether a screen in the shop shows
 * today's boats, when it was last opened, and the one place a link to it is
 * made. Beside it, the shop's public Morning Report, which needs no switch of
 * its own beyond public conditions on Features.
 */
export default async function DockBoardSettingsPage({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}) {
  const { shopSlug } = await params;
  const { db, shop } = await requireShopSurface(shopSlug, {
    allow: canPersonManageShopSettings,
    refusal: { notice: "settings-not-authorized" },
  });
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const link = await dockBoardLink(db, { shopId: shop.id, now: nowDate() });

  return (
    <SettingsEditorPage
      t={t}
      title={t("dock.boardHeading")}
      description={t("dock.boardDescription")}
      banner={undefined}
    >
      <div className="space-y-10">
        <section className="space-y-4">
          <p className="text-sm">
            <span className="font-semibold">
              {link
                ? t("dock.boardOn", {
                    date: formatDateWithYear(link.issuedAt, locale, shop.timezone),
                  })
                : t("dock.boardOff")}
            </span>
            {link ? (
              <span className="text-muted">
                {" · "}
                {link.lastAccessedAt
                  ? t("dock.boardLastOpened", {
                      time: formatWeekdayShortTime(link.lastAccessedAt, locale, shop.timezone),
                    })
                  : t("dock.boardNeverOpened")}
              </span>
            ) : null}
          </p>
          <DockBoardPanel
            on={link !== null}
            words={{
              make: t("dock.boardMake"),
              remake: t("dock.boardRemake"),
              remakeHint: t("dock.boardRemakeHint"),
              turnOff: t("dock.boardTurnOff"),
              busy: t("words.busy.saving"),
              linkLabel: t("dock.boardLinkLabel"),
              linkOnce: t("dock.boardLinkOnce"),
              open: t("dock.boardOpen"),
              copy: t("dock.boardCopy"),
              copied: t("words.did.copied"),
              copyFailed: t("dock.boardCopyFailed"),
            }}
          />
        </section>
        {shop.publicConditionsEnabled ? (
          <SectionCard as="section" padding="lg" className="space-y-1">
            <a
              href={publicConditionsPath(shop.slug)}
              className="font-semibold text-primary underline"
            >
              {t("dock.reportLink")}
            </a>
            <p className="text-sm text-muted">{t("dock.reportLinkHint")}</p>
          </SectionCard>
        ) : null}
      </div>
    </SettingsEditorPage>
  );
}
