import type { Metadata } from "next";
import { canPersonManageWaiverTemplates } from "@/features/waivers/waivers-page";
import { staffPage } from "../../_components/declare-staff-page";
import { SignedWaiversPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Signed waivers — DiveDay",
};

export default staffPage(SignedWaiversPageBody, {
  allow: canPersonManageWaiverTemplates,
  refusal: { notice: "waivers-not-authorized" },
});
