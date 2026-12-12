import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { RequestsPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — it is this segment's `loading.tsx` that stands in while the
// request-scoped reads stream, exactly as on every other staff list. See ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Requests — DiveDay",
};

// **No role gate** (an H-20260724-staff-role-reach amendment): the shop inbox already shows
// every live staff role a stranger's contact and message and lets them answer as the shop.
export default staffPage(RequestsPageBody);
