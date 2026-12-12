import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { WorkOrdersPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Work orders — DiveDay" };

export default staffPage(WorkOrdersPageBody);
