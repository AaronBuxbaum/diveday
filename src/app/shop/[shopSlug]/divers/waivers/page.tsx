import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { SignedWaiversPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Signed waivers — DiveDay",
};

export default staffPage(SignedWaiversPageBody, {
  allow: "manageWaiverTemplates",
  refusal: { notice: "waivers-not-authorized" },
});
