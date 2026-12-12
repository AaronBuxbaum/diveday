import type { Metadata } from "next";
import { canPersonManageBilling } from "@/features/money/billing-page";
import { staffPage } from "../../_components/declare-staff-page";
import { BillingSettingsPageBody } from "./page-body";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Billing — DiveDay" };

export default staffPage(BillingSettingsPageBody, {
  allow: canPersonManageBilling,
  refusal: { notice: "billing-not-authorized" },
});
