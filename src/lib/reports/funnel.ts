import { isOneOf } from "@/lib/platform/is-one-of";
import { FEATURE_PAGE_SLUGS, type FeaturePageSlug } from "@/lib/public-site/feature-pages";
import { MIGRATION_GUIDE_SLUGS } from "@/lib/public-site/migration-guides";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

/**
 * The funnel vocabulary: every page that can send a visitor toward the demo,
 * named once (ADR 20261007-setup-request-form). A registry because a misspelled
 * tag fails silently as a second bucket; `eventSource` clamps what arrives.
 * A page offering one action from several places splits its tag by position;
 * the unsuffixed tag stays the original so history holds. A retired tag is
 * never reused.
 */
const FIXED_SOURCES = [
  "home-hero",
  // Retired: the homepage's annotated screens, one door each. Each step now links to its feature
  // page, whose demo door carries that page's tag (`featureSource`).
  "home-diver-moment",
  "home-desk-moment",
  "home-dock-moment",
  // Retired: the homepage's mid-page demo door.
  "home-mid",
  "home-records",
  "home-records-arriving",
  // Retired: the homepage drawing's door to a self-serve sign-up that no longer exists
  // (ADR 20260925-shops-are-set-up-by-hand).
  "home-drawn",
  "home-closing",
  // The walkthrough's three doors under the player, one per role it names (desk, boat, diver):
  // three people choosing three parts of the demo, so three buckets.
  "home-walk-desk",
  "home-walk-boat",
  "home-walk-diver",
  "nav",
  "product",
  // Retired: `/product`'s dock chapter card (H-20261005-public-pages-sell).
  "product-mid",
  // Retired: the door under `/product`'s capability index.
  "product-index",
  // A switching tag names its destination, not just its page.
  "product-spreadsheet",
  // The one-list band's door onto the switching guides, on /product.
  "product-one-list",
  "pricing",
  "pricing-close",
  "pricing-export",
  "about-rules",
  "about-closing",
  "about-switching",
  // Retired: `/about`'s work band set-up button; the closing pair carries Get set up.
  "about-work",
  "sign-in",
  // `/onboard`'s footer line, on both of the page's faces: the one place the funnel runs in
  // reverse, a reader who came to set up and chose to look first.
  "onboard-demo",
  // `/onboard`'s closed door, for a reader who arrived from an old link: its
  // one button is the set-up form.
  "onboard-closed",
  "setup-sent",
  "switching-hub",
  "switching-hub-preview",
  "switching-spreadsheet",
  "switching-spreadsheet-mid",
  "switching-spreadsheet-close",
  "switching-spreadsheet-concierge",
  "switching-alongside",
  "switching-alongside-close",
  "switching-alongside-concierge",
  // Retired: the demo's three story doors (`/demo/<story>`), one tag per story.
  "story-first-booking",
  "story-returning-diver",
  "story-weather-day",
  // `/hello`, the cold email's page, split by position.
  "hello",
  "hello-close",
  // A prospect preview's link opened after its week: the ended page's door into the live demo and
  // its set-up link.
  "preview-ended",
  // The foot of a trip leader's list for the boat: a boat that got one group
  // ready this way, invited to have every group arrive like it.
  "group-list",
] as const;

/**
 * Guide and feature tags widen the type from data: `guideSource` and
 * `featureSource` are the only builders, and the route 404s an unregistered slug first.
 */
export type FunnelSource =
  | (typeof FIXED_SOURCES)[number]
  | `switching-${string}`
  | `feature-${FeaturePageSlug}`
  | `feature-${FeaturePageSlug}-${FeaturePosition}`;
export type GuidePosition = "mid" | "close" | "concierge";

const GUIDE_POSITIONS: readonly (GuidePosition | undefined)[] = [
  undefined,
  "mid",
  "close",
  "concierge",
];

/** A feature page's doors by position: the hero pair is the page's own tag, `close` the closing band's. */
export type FeaturePosition = "close";

/** The funnel tag for one switching guide, from the slug the route validated. */
export function guideSource(slug: string, position?: GuidePosition): FunnelSource {
  return `switching-${slug}${position ? `-${position}` : ""}`;
}

/** The funnel tag for one feature page's doors, from the registry's own slug. */
export function featureSource(slug: FeaturePageSlug, position?: FeaturePosition): FunnelSource {
  return position ? `feature-${slug}-${position}` : `feature-${slug}`;
}

const KNOWN_SOURCES: readonly FunnelSource[] = [
  ...FIXED_SOURCES,
  ...FEATURE_PAGE_SLUGS.flatMap((slug) => [featureSource(slug), featureSource(slug, "close")]),
  ...MIGRATION_GUIDE_SLUGS.flatMap((slug) =>
    GUIDE_POSITIONS.map((position) => guideSource(slug, position)),
  ),
];

/** Clamp a tag that arrived off a request to a known one, else "unknown". */
export function eventSource(value: unknown): FunnelSource | "unknown" {
  return isOneOf(KNOWN_SOURCES, value) ? value : "unknown";
}

/** The registered switching guide a tag came from, at any position, or null. */
export function guideOfSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return (
    MIGRATION_GUIDE_SLUGS.find((slug) =>
      GUIDE_POSITIONS.some((position) => guideSource(slug, position) === value),
    ) ?? null
  );
}

/** One switching guide, carrying the tag of the door that opened it. */
export function guideHref(slug: string, source: FunnelSource): string {
  return `/switching/${slug}?from=${source}`;
}

/** Where the `/get-set-up` form lives. */
const SET_UP_PATH = "/get-set-up";

/** Where it lands once a request is stored: the thank-you page. */
export const SET_UP_SENT_PATH = `${SET_UP_PATH}/sent`;

/** The "Get set up" door carrying the page's tag; `eventSource` clamps a hand-edited link. */
export function setUpHref(source: FunnelSource): string {
  return `${SET_UP_PATH}?from=${source}`;
}

/** The founder's scheduling page: a 20-minute call. */
export const CALL_URL = "https://calendar.app.google/weoxPQBhbZDviHCp9";

/** The "Book a 20-minute call" door, tagged as `utm_content`. */
export function callHref(source: FunnelSource): string {
  return `${CALL_URL}?utm_source=dive.day&utm_content=${source}`;
}

/** The diver booking-page preview link, tagged; takes the slug so this client-reachable file never imports `src/db`. */
export function scheduleAttributionHref(shopSlug: string, source: FunnelSource): string {
  return `${publicSchedulePath(shopSlug)}?from=${source}`;
}

/** The two doors onto the switching surface; a third is a deliberate edit here. */
export type SwitchingDestination = "/switching" | "/switching/spreadsheet";

/** Builds the URL so the `?from=` query precedes the `#hash` (after it, analytics never sees it). */
export function switchingHref(
  destination: SwitchingDestination,
  source: FunnelSource,
  hash?: string,
): string {
  return `${destination}?from=${source}${hash ? `#${hash}` : ""}`;
}
