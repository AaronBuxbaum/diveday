import type { Metadata } from "next";
import { staffPage } from "../../../../_components/declare-staff-page";
import { IncidentReportPageBody } from "./page-body";

// Every trips/[id] sibling paints from its own `loading.tsx` (ADR
// 20260804-instant-navigation).
export const instant = true;

export const metadata: Metadata = {
  title: "Incident report — DiveDay",
};

export default staffPage(IncidentReportPageBody, { uuids: ["id", "reportId"] });
