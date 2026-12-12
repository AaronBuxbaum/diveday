import type { Metadata } from "next";
import { canPersonManageRentalSettings } from "@/features/gear/rental-settings-page";
import { staffPage } from "../../_components/declare-staff-page";
import { RentalItemsSettingsPageBody } from "./page-body";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Rentals — DiveDay" };

export default staffPage(RentalItemsSettingsPageBody, {
  allow: canPersonManageRentalSettings,
  refusal: { notice: "settings-not-authorized" },
});
