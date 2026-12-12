import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { OrderDetailPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = { title: "Order — DiveDay" };

// An unparseable id names no row. Guarded here rather than in the query
// helper: comparing junk against a `uuid` column raises in Postgres, so
// without this the page 500s where its own notFound() belongs.
// One shop read for both the demo guard and the timezone the order's date is
// written in — a money screen should say "3 Aug" in the shop's own day, not
// the server's.
export default staffPage(OrderDetailPageBody, { uuids: ["id"] });
