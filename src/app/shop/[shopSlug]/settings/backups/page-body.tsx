import { ShopPageHeader } from "@/components/ShopPageHeader";
import type { NoticeTone } from "@/components/ui/tone";
import {
  getBackupSettingsPage,
  type SaveBackupDestinationRefusal,
} from "@/features/records/backup-export";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import type { NoticeCodeOf } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { settingsPaneClass } from "../_components/settings-pane";
import { BackupsSection, deliveryErrorText } from "../export/_components/BackupsSection";
import type { Notice } from "../export/actions";

// Every key here is also a `backup.notice.<code>` key in the staff bundle — the banner below looks
// the words up by the code itself — so the two are renamed together or the banner renders nothing
// (src/lib/platform/staff-notices.ts).
const NOTICE_TONE = {
  saved: "success",
  disconnected: "success",
  "test-delivered": "success",
  "test-failed": "danger",
  invalid: "danger",
  "endpoint-invalid": "danger",
  "endpoint-not-https": "danger",
  "endpoint-private-host": "danger",
  "secret-required": "danger",
  "encryption-key-unset": "danger",
  "encryption-key-invalid": "danger",
  "no-destination": "danger",
} as const satisfies Record<NoticeCodeOf<Notice | SaveBackupDestinationRefusal>, NoticeTone>;

type NoticeCode = keyof typeof NOTICE_TONE;

function noticeFrom(value: string | undefined): NoticeCode | null {
  return value && Object.hasOwn(NOTICE_TONE, value) ? (value as NoticeCode) : null;
}

/**
 * **Backups**, the second tab of Your data: the same bundle the Export tab
 * downloads, weekly, to storage the shop owns (ADR 20260804-shop-owned-backup-export),
 * rendered by `../_components/BackupsSection.tsx`. Not a second feature:
 * `run-backup.ts` builds it from `loadShopExportBundleInput`, the export loader.
 * It shares the Export tab's gate, `canPersonExportShopData`, checked against
 * the database rather than the JWT.
 */
export async function BackupsSettingsPageBody({
  surface: { session, db, shop },
  searchParams: { notice, reason, page },
}: StaffPageBodyProps<{ shopSlug: string }, { notice?: string; reason?: string; page?: string }>) {
  const { destination, deliveries, latestDelivery } = await getBackupSettingsPage(
    db,
    session.user.shopId,
    Number(page) || 1,
  );

  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const banner = noticeFrom(notice);

  const basePath = `/shop/${session.user.shopSlug}/settings/backups`;

  return (
    <main className={settingsPaneClass()}>
      <ShopPageHeader eyebrow={t("settings.main.eyebrow")} title={t("settings.data.backups")} />

      {banner && banner !== "test-delivered" && banner !== "disconnected" ? (
        <p
          className={`mb-6 rounded-lg border p-3 text-sm ${
            NOTICE_TONE[banner] === "success"
              ? "border-success/40 bg-success/10 text-foreground"
              : "border-danger/40 bg-danger/10 text-foreground"
          }`}
          role={NOTICE_TONE[banner] === "danger" ? "alert" : "status"}
        >
          {banner === "test-failed"
            ? t("backup.notice.test-failed", { reason: deliveryErrorText(t, reason ?? null) })
            : t(`backup.notice.${banner}`)}
        </p>
      ) : null}

      <BackupsSection
        t={t}
        locale={locale}
        timeZone={shop.timezone}
        destination={destination}
        deliveries={deliveries}
        latestDelivery={latestDelivery}
        expandDestination={Boolean(
          banner && !["test-delivered", "test-failed", "disconnected"].includes(banner),
        )}
        basePath={basePath}
      />
    </main>
  );
}
