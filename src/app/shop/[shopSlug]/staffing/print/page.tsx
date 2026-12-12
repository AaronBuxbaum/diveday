import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { StaffingPrintPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Crew rota — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(StaffingPrintPageBody);
