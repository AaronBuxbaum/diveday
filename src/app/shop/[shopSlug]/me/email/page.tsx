import type { Metadata } from "next";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { requireShopSurface } from "@/features/accounts/session";
import { getStaffEmailPage } from "@/features/messages/staff-email-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { deskTimeOn } from "@/lib/messages/desk-hours";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { formatTime, formatTimeZoneName } from "@/lib/time/format";
import { PhoneAlerts } from "../../_components/PhoneAlerts";
import { staffPageClass } from "../../_components/staff-page";
import {
  setAfterHoursPingAction,
  setHowItWentEmailAction,
  setSeatSoldEmailAction,
  setWeeklyDigestAction,
} from "./actions";
import { EmailPreferenceSwitch } from "./EmailPreferenceSwitch";

// `instant = true`: every request-scoped read below sits inside this segment's
// `loading.tsx` boundary (ADR 20260804-instant-navigation).
export const instant = true;

/** Static English, like every other staff page's title (issue 1569). */
export const metadata: Metadata = { title: "Email — DiveDay" };

/**
 * **The staffer's own email settings and this phone's alerts** — the Monday email
 * (`src/lib/reports/weekly-digest.ts`) and the after-hours desk ping
 * (`src/lib/messages/desk-hours.ts`), the seat-sold email for an owner or a manager, and for
 * an owner the How it went email (`src/features/day/how-it-went/email.ts`). The
 * emails with no switch carry safety and schedule news and are named as always sent. No `allow` gate, like the calendar feeds: what
 * lands in a person's own inbox is theirs to decide, not shop policy, and the
 * email itself holds counts and links into pages that gate themselves.
 */
export default async function EmailSettingsPage({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}) {
  const { shopSlug } = await params;
  const { db, shop, session } = await requireShopSurface(shopSlug);
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const {
    weeklyDigest: choice,
    afterHours,
    howItWent,
    seatSold,
  } = await getStaffEmailPage(db, {
    shopId: shop.id,
    personId: session.user.personId,
  });
  const wanted = choice?.wanted ?? false;
  const pinged = afterHours?.wanted ?? false;
  const now = nowDate();
  const deskTime = (minute: number) =>
    formatTime(deskTimeOn(minute, now, shop.timezone), locale, shop.timezone);

  return (
    <main className={staffPageClass("reading")}>
      <ShopPageHeader eyebrow={t("settings.security.title")} title={t("emailSettings.title")} />
      <div className="space-y-10">
        {/* Empty on a browser that cannot push: the switch renders nothing. */}
        <div className="rounded-inset bg-surface-sunken/70 p-4 empty:hidden">
          <PhoneAlerts t={t} />
        </div>
        <SectionCard aria-label={t("emailSettings.digest.heading")}>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
            <h2 className={SECTION_TITLE_CLASS}>{t("emailSettings.digest.heading")}</h2>
            <EmailPreferenceSwitch
              wanted={wanted}
              label={t("emailSettings.digest.heading")}
              saving={t("words.busy.saving")}
              failed={t("emailSettings.saveFailed")}
              save={setWeeklyDigestAction.bind(null, shop.slug)}
            />
          </div>
          <p className="mt-2 text-sm text-muted">
            {t("emailSettings.digest.description", {
              zone: formatTimeZoneName(locale, shop.timezone),
            })}
          </p>
          <a
            href={shopPath(shop.slug, "me", "email", "preview")}
            target="_blank"
            rel="noopener"
            className={buttonClass({ variant: "link", flush: true, className: "mt-3" })}
          >
            {t("emailSettings.digest.preview")}
          </a>
        </SectionCard>
        <SectionCard aria-label={t("emailSettings.afterHours.heading")}>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
            <h2 className={SECTION_TITLE_CLASS}>{t("emailSettings.afterHours.heading")}</h2>
            <EmailPreferenceSwitch
              wanted={pinged}
              label={t("emailSettings.afterHours.heading")}
              saving={t("words.busy.saving")}
              failed={t("emailSettings.saveFailed")}
              save={setAfterHoursPingAction.bind(null, shop.slug)}
            />
          </div>
          <p className="mt-2 text-sm text-muted">
            {t("emailSettings.afterHours.description", {
              opens: deskTime(shop.deskOpensMinute),
              closes: deskTime(shop.deskClosesMinute),
              zone: formatTimeZoneName(locale, shop.timezone),
            })}
          </p>
        </SectionCard>
        {howItWent ? (
          <SectionCard aria-label={t("emailSettings.howItWent.heading")}>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
              <h2 className={SECTION_TITLE_CLASS}>{t("emailSettings.howItWent.heading")}</h2>
              <EmailPreferenceSwitch
                wanted={howItWent.wanted}
                label={t("emailSettings.howItWent.heading")}
                saving={t("words.busy.saving")}
                failed={t("emailSettings.saveFailed")}
                save={setHowItWentEmailAction.bind(null, shop.slug)}
              />
            </div>
            <p className="mt-2 text-sm text-muted">{t("emailSettings.howItWent.description")}</p>
          </SectionCard>
        ) : null}
        {seatSold ? (
          <SectionCard aria-label={t("emailSettings.seatSold.heading")}>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
              <h2 className={SECTION_TITLE_CLASS}>{t("emailSettings.seatSold.heading")}</h2>
              <EmailPreferenceSwitch
                wanted={seatSold.wanted}
                label={t("emailSettings.seatSold.heading")}
                saving={t("words.busy.saving")}
                failed={t("emailSettings.saveFailed")}
                save={setSeatSoldEmailAction.bind(null, shop.slug)}
              />
            </div>
            <p className="mt-2 text-sm text-muted">{t("emailSettings.seatSold.description")}</p>
          </SectionCard>
        ) : null}
        <p className="text-sm text-muted">{t("emailSettings.alwaysSent")}</p>
      </div>
    </main>
  );
}
