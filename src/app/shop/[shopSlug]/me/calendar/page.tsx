import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { CalendarSubscriptionsPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

/**
 * Static metadata resolves before locale negotiation, so it stays English —
 * the same documented exemption every other page's title carries (docs ADR
 * 20260729-diver-copy-localization).
 */
export const metadata: Metadata = { title: "Calendar subscriptions — DiveDay" };

// No `allow` gate, deliberately: a staff calendar subscription is a personal
// feed, not shop policy, which is why it lives under `/me` and not Settings.
export default staffPage(CalendarSubscriptionsPageBody);
