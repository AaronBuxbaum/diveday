import type { Metadata } from "next";
import { canPersonManageShopSettings } from "@/features/shop-setup/embed-settings-page";
import { staffPage } from "../../_components/declare-staff-page";
import { EmbedSettingsPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Website embed — DiveDay" };

export default staffPage(EmbedSettingsPageBody, {
  allow: canPersonManageShopSettings,
  refusal: { notice: "settings-not-authorized" },
});
