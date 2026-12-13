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

// ORDER IS LOAD-BEARING: the gate is awaited to completion, alone, before a
// single one of this page's own reads is *started*. Checked against the
// database, not the JWT; see the download route. Refused staff land on Today with a notice
// rather than a silent redirect.
//
// Do not hoist a read above or alongside this await: `redirect()` throws,
// which unwinds this render, but a load already in flight would have touched
// the roster before the refusal landed.
//
// The one read `requireShopSurface` necessarily performs *ahead* of the gate
// is the shop row itself — the tenant the gate is scoped to, and nothing this
// page displays on its own.
export default staffPage(DataOutSettingsPageBody, {
  allow: canPersonExportShopData,
  refusal: { notice: "export-not-authorized" },
});
