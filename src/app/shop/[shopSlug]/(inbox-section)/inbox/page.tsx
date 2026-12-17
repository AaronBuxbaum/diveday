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

// No gate of its own: every live staff role may read this and answer it.
export default staffPage(InboxPageBody);
