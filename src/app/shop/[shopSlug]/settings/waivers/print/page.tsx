import type { Metadata } from "next";
import { staffPage } from "../../../_components/declare-staff-page";
import { BlankReleasePageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Blank release — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(BlankReleasePageBody, {
  allow: "manageWaiverTemplates",
  refusal: { notice: "waivers-not-authorized" },
});
