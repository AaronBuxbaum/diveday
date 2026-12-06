/**
 * Stable fixture identifiers shared with browser tests. Keep this module free
 * of imports so discovery does not load the database and full seed graph.
 */

/** The seeded reef booking whose recap link is deterministic. */
export const DEMO_RECAP_BOOKING_ID = "0de3c0de-1eaf-4b0a-9c0f-000000000001";

/** The canonical demo reef departure whose genuine URL is printed on public sheets. */
export const DEMO_TODAY_TRIP_ID = "0de3c0de-1eaf-4b0a-9c0f-000000000002";

/** The canonical demo's two hulls, whose ids are signed into the boat tags it prints. */
export const DEMO_BOAT_IDS = {
  "Mantis I": "0de3c0de-1eaf-4b0a-9c0f-000000000003",
  "Mantis II": "0de3c0de-1eaf-4b0a-9c0f-000000000004",
} as const;

/** Listed shops beside the canonical demo, with no staff or bookings. */
export const LISTED_SHOP_SLUGS = ["reef-line-divers", "keys-current-charters"] as const;

/** Blue Mantis's own blue, worn by the canonical demo (`shop-brand.ts`). */
export const DEMO_SHOP_BRAND_COLOR = "#1d5fa3";

/** Mantis green, used only when a minted shop requests the brand fixture. */
export const MINTED_DEMO_BRAND_COLOR = "#158462";

/** The boat at sea's names, by day and at dusk (`boat-at-sea.ts`). */
export const AT_SEA_DAY_TITLE = "Two-Tank Reef — Molasses & Pickles";
export const AT_SEA_DUSK_TITLE = "Dusk & Night Two-Tank — French Reef";
