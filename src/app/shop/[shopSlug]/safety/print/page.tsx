import type { Metadata } from "next";
import { canPersonViewShopReports } from "@/features/safety/safety-report";
import { staffPage } from "../../_components/declare-staff-page";
import { SafetyPrintPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Safety record — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(SafetyPrintPageBody, {
  allow: canPersonViewShopReports,
  refusal: { notice: "reports-not-authorized" },
});
