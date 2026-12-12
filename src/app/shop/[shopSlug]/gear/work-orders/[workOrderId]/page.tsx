import type { Metadata } from "next";
import { staffPage } from "../../../_components/declare-staff-page";
import { WorkOrderPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Work order — DiveDay" };

export default staffPage(WorkOrderPageBody, { uuids: ["workOrderId"] });
