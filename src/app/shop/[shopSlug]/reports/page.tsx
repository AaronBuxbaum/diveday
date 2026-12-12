import type { Metadata } from "next";
import { canPersonViewShopReports } from "@/features/reports/reports-page";
import { staffPage } from "../_components/declare-staff-page";
import { ReportsPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints immediately — this segment's
// `loading.tsx`, with no request read above it. Since the staff shell became synchronous (issue
// 1446) that holds for a cold, direct visit too: the shell's session, shop row and nav stream in
// beside the page from `ShopChrome` rather than above it, so the route gets a static shell and its
// own reads are the only ones the reader waits on. See ADR 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Reports — DiveDay",
};

// Checked against the database, not the JWT, so a revoked manager loses
// revenue access immediately (see canPersonViewShopReports).
//
// A refusal lands on Today, the nearest parent surface with a notice code it handles, because
// a refusal that redirects saying nothing reads as a dead link. The nav already hides this
// destination from non-owners/managers (ADR 20260724-role-gated-surfaces-hide-not-explain);
// this landing is for a bookmark, a deep link, or a role that changed.
export default staffPage(ReportsPageBody, {
  allow: canPersonViewShopReports,
  refusal: { notice: "reports-not-authorized" },
});
