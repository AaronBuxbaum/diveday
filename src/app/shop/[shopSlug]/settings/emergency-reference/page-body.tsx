import { getEmergencyReferencePage } from "@/features/safety/emergency-reference-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { EmergencyReferenceForm } from "../_components/editors/BoatsSitesEditors";
import { SettingsEditorPage } from "../_components/SettingsEditorPage";
import { emergencyReferenceNoticeMessages } from "../sub-page-notices";

/** The numbers a crew dials in an emergency, and the plan, which ride on the boat manifest offline. */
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
