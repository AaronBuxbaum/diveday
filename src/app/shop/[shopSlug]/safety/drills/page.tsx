import type { Metadata } from "next";
import { canPersonViewShopReports } from "@/features/safety/safety-report";
import { staffPage } from "../../_components/declare-staff-page";
import { SafetyDrillsPageBody } from "./page-body";

// Paints from its own `loading.tsx`, like the Safety overview beside it.
export const instant = true;

export const metadata: Metadata = {
  title: "Drills — DiveDay",
};

export default staffPage(SafetyDrillsPageBody, {
  allow: canPersonViewShopReports,
  refusal: { notice: "reports-not-authorized" },
});
