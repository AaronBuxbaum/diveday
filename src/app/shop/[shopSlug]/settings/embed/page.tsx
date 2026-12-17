import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { EmbedSettingsPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Website embed — DiveDay" };

export default staffPage(EmbedSettingsPageBody, {
  allow: "manageShopSettings",
  refusal: { notice: "settings-not-authorized" },
});
