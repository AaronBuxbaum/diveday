import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { InboxPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx` is what stands in while the
// request-scoped reads stream, exactly as on every other staff list. See ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Inbox — DiveDay",
};

// No gate of its own: every live staff role may read this and answer it. `requireShopSurface`
// is still the whole check: `requireStaffSession` re-reads the account's live roles on every
// request and sends a disabled, deleted or fully demoted staffer to `/sign-in?session=ended`,
// so a stale 30-day token buys nobody the shop's messages.
export default staffPage(InboxPageBody);
