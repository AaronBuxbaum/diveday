import type { Metadata } from "next";
import { staffPage } from "../../../../../_components/declare-staff-page";
import { SignedWaiverSheetPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Signed waiver — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(SignedWaiverSheetPageBody, { uuids: ["personId", "recordId"] });
