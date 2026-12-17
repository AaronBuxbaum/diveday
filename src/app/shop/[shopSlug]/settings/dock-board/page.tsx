import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { DockBoardSettingsPageBody } from "./page-body";

export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Dock Board — DiveDay" };

export default staffPage(DockBoardSettingsPageBody, {
  allow: "manageShopSettings",
  refusal: { notice: "settings-not-authorized" },
});
