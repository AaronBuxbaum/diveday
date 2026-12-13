import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { GearUnitPageBody } from "./page-body";

// See the register page's copy of this comment (ADR 20260804-instant-navigation).
export const instant = true;

export const metadata: Metadata = { title: "Gear unit — DiveDay" };

export default staffPage(GearUnitPageBody, { uuids: ["id"] });
