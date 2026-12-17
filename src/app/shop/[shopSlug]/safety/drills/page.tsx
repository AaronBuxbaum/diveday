import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { SafetyDrillsPageBody } from "./page-body";

// Paints from its own `loading.tsx`, like the Safety overview beside it.
export const instant = true;

export const metadata: Metadata = {
  title: "Drills — DiveDay",
};

export default staffPage(SafetyDrillsPageBody, {
  allow: "viewShopReports",
  refusal: { notice: "reports-not-authorized" },
});
