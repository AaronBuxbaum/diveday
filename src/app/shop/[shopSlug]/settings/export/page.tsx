import type { Metadata } from "next";
import { canPersonExportShopData } from "@/db/export";
import { staffPage } from "../../_components/declare-staff-page";
import { DataOutSettingsPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English (ADR 20260729-diver-copy-localization). */
export const metadata: Metadata = { title: "Data export — DiveDay" };

// ORDER IS LOAD-BEARING: the gate is awaited to completion, alone, before a single one of this
// page's own reads is *started*.
export default staffPage(DataOutSettingsPageBody, {
  allow: canPersonExportShopData,
  refusal: { notice: "export-not-authorized" },
});
