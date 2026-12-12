import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { ScheduleMonthPageBody } from "./page-body";

// The staff family's contract (ADR 20260804-instant-navigation): this segment's `loading.tsx`
// paints first, and nothing above it reads the request.
export const instant = true;

export const metadata: Metadata = {
  title: "Month — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(ScheduleMonthPageBody);
