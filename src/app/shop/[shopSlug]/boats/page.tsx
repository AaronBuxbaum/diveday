import type { Metadata } from "next";
import { canPersonManageBoats } from "@/features/crew-and-boats/boats-page";
import { staffPage } from "../_components/declare-staff-page";
import { BoatsSettingsPageBody } from "./page-body";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Boats — DiveDay" };

export default staffPage(BoatsSettingsPageBody, {
  allow: canPersonManageBoats,
  refusal: { notice: "settings-not-authorized" },
});
