import type { Metadata } from "next";
import { staffPage } from "../../../../_components/declare-staff-page";
import { ClaimTagPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Claim tag — DiveDay" };

export default staffPage(ClaimTagPageBody, { uuids: ["workOrderId"] });
