import type { Metadata } from "next";
import { staffPage } from "../../../../_components/declare-staff-page";
import { DisputeSheetPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Dispute sheet — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(DisputeSheetPageBody, {
  allow: "exportDisputeSheet",
  refusal: ({ id }) => ({ notice: "dispute-not-authorized", landing: ["orders", id] }),
  uuids: ["id"],
});
