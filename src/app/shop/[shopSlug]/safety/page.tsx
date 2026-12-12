import type { Metadata } from "next";
import { canPersonViewShopReports } from "@/features/safety/safety-report";
import { staffPage } from "../_components/declare-staff-page";
import { SafetyReportPageBody } from "./page-body";

// Paints from its own `loading.tsx`, like Reports (ADR 20260804-instant-navigation).
export const instant = true;

export const metadata: Metadata = {
  title: "Safety — DiveDay",
};

// The Reports gate, re-read against the database; a refusal lands on Today
// with its reason, as Reports' own does.
export default staffPage(SafetyReportPageBody, {
  allow: canPersonViewShopReports,
  refusal: { notice: "reports-not-authorized" },
});
