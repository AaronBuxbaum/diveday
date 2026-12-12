import type { Metadata } from "next";
import { canPersonManageShopSettings } from "@/features/shop-setup/features-page";
import { staffPage } from "../../_components/declare-staff-page";
import { FeaturesPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Features — DiveDay" };

export default staffPage(FeaturesPageBody, {
  allow: canPersonManageShopSettings,
  refusal: { notice: "settings-not-authorized" },
});
