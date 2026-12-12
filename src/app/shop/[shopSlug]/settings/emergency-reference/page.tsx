import type { Metadata } from "next";
import { canPersonManageShopSettings } from "@/features/safety/emergency-reference-page";
import { staffPage } from "../../_components/declare-staff-page";
import { EmergencyReferenceSettingsPageBody } from "./page-body";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Emergency reference — DiveDay" };

export default staffPage(EmergencyReferenceSettingsPageBody, {
  allow: canPersonManageShopSettings,
  refusal: { notice: "settings-not-authorized" },
});
