import { SectionCard } from "@/components/ui/card";
import { dockBoardLink } from "@/features/boarding/dock-board";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import { publicConditionsPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { formatDateWithYear, formatWeekdayShortTime } from "@/lib/time/format";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { SettingsEditorPage } from "../_components/SettingsEditorPage";
import { DockBoardPanel } from "./DockBoardPanel";

/**
 * **The Dock Board's switch** (glossary): whether a screen in the shop shows today's boats, when it
 * was last opened, and the one place a link to it is made.
 */
export async function DockBoardSettingsPageBody({
  surface: { db, shop },
}: StaffPageBodyProps<{ shopSlug: string }>) {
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
          <StaffIntlProvider
            locale={locale}
            timeZone={shop.timezone}
            namespaces={[
              "dock.boardMake",
              "dock.boardRemake",
              "dock.boardRemakeHint",
              "dock.boardTurnOff",
              "dock.boardLinkLabel",
              "dock.boardLinkOnce",
              "dock.boardOpen",
              "dock.boardCopy",
              "dock.boardCopyFailed",
              "words.busy.saving",
              "words.did.copied",
            ]}
          >
            <DockBoardPanel on={link !== null} />
          </StaffIntlProvider>
        </section>
        {shop.morningReportEnabled ? (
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
