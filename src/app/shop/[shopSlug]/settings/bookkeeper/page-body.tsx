import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { MonthEndSection } from "../../reports/_components/MonthEndSection";
import { SettingsEditorPage } from "../_components/SettingsEditorPage";

export async function BookkeeperSettingsPageBody({
  surface: { shop },
}: StaffPageBodyProps<{ shopSlug: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  return (
    <SettingsEditorPage t={t} title={t("reports.bookkeeper.label")} banner={undefined}>
      <MonthEndSection locale={locale} timeZone={shop.timezone} t={t} />
    </SettingsEditorPage>
  );
}
