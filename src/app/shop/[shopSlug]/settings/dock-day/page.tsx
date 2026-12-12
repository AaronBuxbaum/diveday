import type { Metadata } from "next";
import { canPersonManageShopSettings } from "@/features/boarding/dock-day-page";
import { staffPage } from "../../_components/declare-staff-page";
import { DockDaySettingsPageBody } from "./page-body";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Dock-day rhythm — DiveDay" };

export default staffPage(DockDaySettingsPageBody, {
  allow: canPersonManageShopSettings,
  refusal: { notice: "settings-not-authorized" },
});
