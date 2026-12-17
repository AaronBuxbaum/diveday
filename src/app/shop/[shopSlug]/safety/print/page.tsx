import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { SafetyPrintPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Safety record — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(SafetyPrintPageBody, {
  allow: "viewShopReports",
  refusal: { notice: "reports-not-authorized" },
});
