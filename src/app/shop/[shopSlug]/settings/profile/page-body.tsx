import { buttonClass } from "@/components/ui/button";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { publicSchedulePath } from "@/lib/public-site/public-routes";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { ProfileForm } from "../_components/editors/ProfileForm";
import { SettingsEditorPage } from "../_components/SettingsEditorPage";
import { profileNoticeMessages } from "../sub-page-notices";

/**
 * The storefront's tagline, about prose, logo, colour, display face, cover
 * photo and badges, with the brand preview between them.
 *
 * Its own page: a form this long is a page wearing a
 * disclosure, so the hub lists it as a door and this is what the door opens.
 * The editor is the row's own, unchanged, and its action answers here with a
 * plain `?notice=` (`sub-page-notices.ts`).
 */
export async function ProfileSettingsPageBody({
  surface: { shop },
  searchParams: { notice },
}: StaffPageBodyProps<{ shopSlug: string }, { notice?: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);

  return (
    <SettingsEditorPage
      t={t}
      title={t("settings.main.profile.heading")}
      description={t("settings.main.profile.description")}
      banner={noticeFromParam(notice, profileNoticeMessages(t))}
      // The saved storefront opens in a new tab, so a draft in this form
      // survives the look.
      actions={
        <a
          href={publicSchedulePath(shop.slug)}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass({ variant: "link", flush: true })}
        >
          {t("settings.main.profile.viewStorefront")}
        </a>
      }
    >
      <ProfileForm shop={shop} t={t} locale={locale} />
    </SettingsEditorPage>
  );
}
