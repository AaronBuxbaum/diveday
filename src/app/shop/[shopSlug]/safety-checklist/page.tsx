import type { Metadata } from "next";
import { staffPage } from "../_components/declare-staff-page";
import { SafetyChecklistPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Pre-departure checklist — DiveDay" };

// The checklist's own gate: owner and manager, as Settings was.
export default staffPage(SafetyChecklistPageBody, {
  allow: "manageSafetyChecklist",
  refusal: { notice: "settings-not-authorized" },
});
