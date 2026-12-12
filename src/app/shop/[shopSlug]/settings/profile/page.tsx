import type { Metadata } from "next";
import { canPersonManageShopSettings } from "@/db/accounts/authz";
import { staffPage } from "../../_components/declare-staff-page";
import { ProfileSettingsPageBody } from "./page-body";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Shop profile & branding — DiveDay" };

export default staffPage(ProfileSettingsPageBody, {
  allow: canPersonManageShopSettings,
  refusal: { notice: "settings-not-authorized" },
});
