import type { Metadata } from "next";
import { canPersonManageWaiverTemplates } from "@/db/waivers/waivers";
import { staffPage } from "../../../_components/declare-staff-page";
import { BlankReleasePageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Blank release — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(BlankReleasePageBody, {
  allow: canPersonManageWaiverTemplates,
  refusal: { notice: "waivers-not-authorized" },
});
