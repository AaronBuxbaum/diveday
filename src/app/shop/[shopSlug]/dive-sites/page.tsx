import type { Metadata } from "next";
import { staffPage } from "../_components/declare-staff-page";
import { catalogPageMetadata } from "./dive-site-page-metadata";
import { DiveSitesPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ shopSlug: string }>;
  searchParams: Promise<{ view?: string; template?: string }>;
}): Promise<Metadata> {
  const { shopSlug } = await params;
  return catalogPageMetadata(shopSlug, await searchParams);
}

export default staffPage(DiveSitesPageBody);
