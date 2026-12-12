import type { Metadata } from "next";
import { canPersonManageStaffAccounts } from "@/features/crew-and-boats/team-settings-page";
import { staffPage } from "../../_components/declare-staff-page";
import { TeamSettingsPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = { title: "Team — DiveDay" };

// Settings, not Today: Team is a Settings sub-page, and the nearest parent
// surface is where a refusal explains itself best (the same landing the
// promos and WhatsApp gates already use). A code the destination handles,
// never a silent teleport.
export default staffPage(TeamSettingsPageBody, {
  allow: canPersonManageStaffAccounts,
  refusal: { notice: "team-not-authorized" },
});
