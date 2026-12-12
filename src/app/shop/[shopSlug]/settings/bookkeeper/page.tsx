import { canPersonExportShopData } from "@/db/export";
import { staffPage } from "../../_components/declare-staff-page";
import { BookkeeperSettingsPageBody } from "./page-body";

export const instant = true;

export const metadata = { title: "Bookkeeper’s email — DiveDay" };

export default staffPage(BookkeeperSettingsPageBody, {
  allow: canPersonExportShopData,
  refusal: { notice: "settings-not-authorized" },
});
