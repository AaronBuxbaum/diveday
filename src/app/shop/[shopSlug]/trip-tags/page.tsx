import type { Metadata } from "next";
import { canPersonManageTripTags } from "@/features/trips/trip-tags-page";
import { staffPage } from "../_components/declare-staff-page";
import { TripTagsSettingsPageBody } from "./page-body";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Trip tags — DiveDay" };

export default staffPage(TripTagsSettingsPageBody, {
  allow: canPersonManageTripTags,
  refusal: { notice: "settings-not-authorized" },
});
