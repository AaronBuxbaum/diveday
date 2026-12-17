import { SettingsDoorRow } from "../SettingsRows";
import type { SettingsView } from "./kit";

/**
 * **The rental row of the Bookings group**: one door to the Rentals page, where what a shop rents,
 * what it charges and the terms every rental ticket prints are set together.
 */
export function rentalRows(view: SettingsView) {
  const { shopSlug, t } = view;
  return (
    <>
      {/* Currency is not here: it lives in the "Units" row with depth and water temperature. */}
      <SettingsDoorRow
        href={`/shop/${shopSlug}/settings/rentals`}
        heading={t("settings.main.rentals.heading")}
      />
    </>
  );
}
