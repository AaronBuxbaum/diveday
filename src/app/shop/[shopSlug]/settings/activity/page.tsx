import type { Metadata } from "next";
import { canPersonViewShopActivity } from "@/features/shop-setup/shop-activity-page";
import { staffPage } from "../../_components/declare-staff-page";
import { ShopActivityPageBody } from "./page-body";

// The settings segment's own skeleton paints while the log is read (ADR
// 20260804-instant-navigation); nothing above `{children}` waits.
export const instant = true;

export const metadata: Metadata = { title: "Activity — DiveDay" };

export default staffPage(ShopActivityPageBody, {
  allow: canPersonViewShopActivity,
  refusal: { notice: "activity-not-authorized" },
});
