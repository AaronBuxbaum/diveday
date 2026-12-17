import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { FeaturesPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Features — DiveDay" };

export default staffPage(FeaturesPageBody, {
  allow: "manageShopSettings",
  refusal: { notice: "settings-not-authorized" },
});
