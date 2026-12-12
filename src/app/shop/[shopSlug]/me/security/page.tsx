import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { SecurityPageBody } from "./page-body";

// This page reads live account security state, but the segment's
// loading boundary still provides the static shell while those reads resolve.
export const instant = true;

/**
 * Static, like every other page under `/shop/**`.
 *
 * This was the tree's one staff `generateMetadata`, and it resolved the shop
 * **by the URL slug** to negotiate a locale for the title — a read of a tenant
 * row before anyone had shown the reader owns it. The body below is gated
 * properly by `requireShopSurface`, so nothing of that shop rendered; what
 * leaked was its configured language, in a `<title>`, to anyone who could
 * guess a slug. Small, and not a reason to keep the only exception in the
 * subtree.
 *
 * The English title is what the other forty-six staff pages do — route
 * metadata is a browser tab and a bookmark, not a surface, so the locale it
 * cost a tenant read to negotiate was never worth the negotiation.
 */
export const metadata: Metadata = { title: "Account settings — DiveDay" };

export default staffPage(SecurityPageBody);
