import type { Metadata } from "next";
import { canPersonImportShopData } from "@/features/records/import";
import { staffPage } from "../../_components/declare-staff-page";
import { ImportPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = { title: "Import — DiveDay" };

// Settings, not Today — Import is a Settings sub-page, and its parent is
// where the refusal is legible. Same pattern as promos/WhatsApp/team.
export default staffPage(ImportPageBody, {
  allow: canPersonImportShopData,
  refusal: { notice: "import-not-authorized" },
});
