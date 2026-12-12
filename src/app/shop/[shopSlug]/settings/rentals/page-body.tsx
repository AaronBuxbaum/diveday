import { getRentalSettingsPage } from "@/features/gear/rental-settings-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { RentalsForm } from "../_components/editors/RentalsForm";
import { SettingsEditorPage } from "../_components/SettingsEditorPage";
import { rentalsNoticeMessages } from "../sub-page-notices";

/**
 * **Rentals**: what the shop rents, what it charges, the terms a rental
 * ticket prints and how often a customer's regulator is serviced, in one table
 * and one save. Unticked kinds drop off the kit form; a diver whose fit still
 * asks for one is counted under the table, never cleared.
 */
export async function RentalItemsSettingsPageBody({
  surface: { db, shop },
  searchParams: { notice },
}: StaffPageBodyProps<{ shopSlug: string }, { notice?: string }>) {
  const [locale, { droppedFits }] = await Promise.all([
    requestLocale(shop.defaultLocale),
    getRentalSettingsPage(db, shop),
  ]);
  const t = staffTranslator(locale);

  return (
    <SettingsEditorPage
      t={t}
      title={t("settings.main.rentals.heading")}
      description={t("settings.main.rentals.detail")}
      banner={noticeFromParam(notice, rentalsNoticeMessages(t))}
    >
      <RentalsForm shop={shop} t={t} locale={locale} droppedFits={droppedFits} />
    </SettingsEditorPage>
  );
}
