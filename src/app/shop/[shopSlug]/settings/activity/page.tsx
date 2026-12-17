import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { ShopActivityPageBody } from "./page-body";

// The settings segment's own skeleton paints while the log is read (ADR
// 20260804-instant-navigation); nothing above `{children}` waits.
export const instant = true;

export const metadata: Metadata = { title: "Activity — DiveDay" };

export default staffPage(ShopActivityPageBody, {
  allow: "viewShopActivity",
  refusal: { notice: "activity-not-authorized" },
});
