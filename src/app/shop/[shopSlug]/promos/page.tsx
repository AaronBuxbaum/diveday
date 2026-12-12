import type { Metadata } from "next";
import { canPersonManagePaymentSettings } from "@/features/money/promos-page";
import { staffPage } from "../_components/declare-staff-page";
import { PromosPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints immediately — this segment's
// `loading.tsx`, with no request read above it. Since the staff shell became synchronous (issue
// 1446) that holds for a cold, direct visit too: the shell's session, shop row and nav stream in
// beside the page from `ShopChrome` rather than above it, so the route gets a static shell and its
// own reads are the only ones the reader waits on. See ADR 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Promo codes — DiveDay",
};

// Lands on Today, with its own notice code so the reader gets the promo-specific explanation
// (`promos.notice.notAuthorized`). Settings is owner/manager work and takes the same gate this
// one just failed, so landing there would be a second bounce that drops the reason.
export default staffPage(PromosPageBody, {
  allow: canPersonManagePaymentSettings,
  refusal: { notice: "promos-not-authorized" },
});
