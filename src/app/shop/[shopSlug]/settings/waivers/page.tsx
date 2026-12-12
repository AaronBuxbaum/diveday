import type { Metadata } from "next";
import { canPersonManageWaiverTemplates } from "@/features/waivers/waivers-page";
import { staffPage } from "../../_components/declare-staff-page";
import { WaiversPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Waivers and forms — DiveDay",
};

// The waiver is the shop's legal instrument; editing it is owner/manager work
// (H-20260724-staff-role-reach, ADR 20260724-role-authorization). Refused staff land on Today
// with a notice rather than a silent redirect.
export default staffPage(WaiversPageBody, {
  allow: canPersonManageWaiverTemplates,
  refusal: { notice: "waivers-not-authorized" },
});
