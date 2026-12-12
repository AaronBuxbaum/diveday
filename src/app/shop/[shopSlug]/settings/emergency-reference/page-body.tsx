import { getEmergencyReferencePage } from "@/features/safety/emergency-reference-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { EmergencyReferenceForm } from "../_components/editors/BoatsSitesEditors";
import { SettingsEditorPage } from "../_components/SettingsEditorPage";
import { emergencyReferenceNoticeMessages } from "../sub-page-notices";

/**
 * The numbers a crew dials during, and the plan, which ride on the boat
 * manifest offline. Not gated on boat diving: a shore
 * operation needs a chamber number as much as a boat does.
 *
 * Its own page: a form this long is a page wearing a
 * disclosure, so the hub lists it as a door and this is what the door opens.
 * The editor is the row's own, unchanged, and its action answers here with a
 * plain `?notice=` (`sub-page-notices.ts`).
 */
export async function EmergencyReferenceSettingsPageBody({
  surface: { db, shop },
  searchParams: { notice },
}: StaffPageBodyProps<{ shopSlug: string }, { notice?: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const { consentByName } = await getEmergencyReferencePage(db, shop);

  return (
    <SettingsEditorPage
      t={t}
      title={t("settings.main.emergency.heading")}
      banner={noticeFromParam(notice, emergencyReferenceNoticeMessages(t))}
      unframed
    >
      <EmergencyReferenceForm
        shop={shop}
        t={t}
        locale={locale}
        consentByName={consentByName}
        alertOpen={notice === "shore-alert-invalid" || notice === "shore-alert-consent-missing"}
      />
    </SettingsEditorPage>
  );
}
