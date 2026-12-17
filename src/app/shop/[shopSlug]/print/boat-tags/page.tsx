import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { BoatTagsSheetPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Boat tags — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(BoatTagsSheetPageBody, {
  allow: "manageBoats",
  refusal: { notice: "settings-not-authorized" },
});
