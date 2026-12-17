import { staffPage } from "../../_components/declare-staff-page";
import { BookkeeperSettingsPageBody } from "./page-body";

export const instant = true;

export const metadata = { title: "Bookkeeper’s email — DiveDay" };

export default staffPage(BookkeeperSettingsPageBody, {
  allow: "exportShopData",
  refusal: { notice: "settings-not-authorized" },
});
