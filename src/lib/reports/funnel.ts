import { FEATURE_PAGE_SLUGS, type FeaturePageSlug } from "@/lib/public-site/feature-pages";
import { MIGRATION_GUIDE_SLUGS } from "@/lib/public-site/migration-guides";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

/**
 * The funnel vocabulary: every page that can send a visitor toward the demo,
 * named once. `demo_entered` and `setup_requested` carry one of these tags so
 * both doors can be read per surface: the demo form posts it, and the set-up
 * door carries it to `/get-set-up?from=`, whose form posts it back (ADR
 * 20261007-setup-request-form).
 *
 * A registry rather than a loose string, because the failure it prevents is
 * silent: a misspelled tag doesn't error, it just opens a second bucket that
 * looks like a real page with suspiciously few visits. Tags are chosen from
 * this list at the call site (`<FunnelTag>`), and anything that
 * arrives off a request is clamped back to it by `eventSource`.
 *
 * A page that offers the same action from more than one place splits its tag by
 * position (`home-hero` / `home-closing`, `pricing` / `pricing-close`,
 * `about-rules` / `about-closing`)
 * — otherwise a mid-page door added to answer "one CTA at the bottom of ten
 * sections" folds into the page total and can never be shown to have earned its
 * place. The unsuffixed tag stays the page's original one so attribution
 * history doesn't break when a new position is added beside it.
 *
 * A tag stays registered after its door is removed, so the history it collected
 * still reads — but a retired tag is **not** free to reuse, because new traffic
 * would land in the same bucket as the old and neither could be read on its own.
 * A new door needs a new tag.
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
  // The records band's two doors onto the switching surface: `home-records` is the band-level link
  // to the hub, `home-records-arriving` the spreadsheet door inside the "Coming in" column. Which of
  // them a spreadsheet shop uses is the question (docs/product/marketing.md).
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
  // The in-page switching doors on `/product` and `/about`, one each, so they take the page's name
  // rather than a position suffix. They are a different action from the demo tags: the reader goes
  // to read about moving.
  //
  // **A switching tag names its destination, not just its page**, because the question these
  // numbers answer is which of the two destinations a reader chose. So `product-spreadsheet` groups
  // with `home-records-arriving` (the spreadsheet guide direct) and `about-switching` with
  // `home-records` (the hub, which forks). A third page's door follows the same rule: name where it
  // goes.
  "product-spreadsheet",
  // The one-list band's door onto the switching guides, on /product.
  "product-one-list",
  "pricing",
  "pricing-close",
  // The export band's annotated screen ends in one door into the demo as the owner, who downloads
  // the export: a reader who opened the demo from "what if I leave?" is a different moment from
  // either pricing pair.
  "pricing-export",
  // `/about`'s two demo positions: a reader who moved at the four checkable rules is a different
  // moment from one who arrived at the closing band. `about-closing` stays the page's original tag
  // so its history spans the split.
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
  // The thank-you page after a set-up request: one door into the demo while
  // the reader waits for a reply. Its own tag, because a demo opened by
  // somebody who has already asked to be set up is a different moment from a
  // demo opened instead of asking.
  "setup-sent",
  "switching-hub",
  // The hub's annotated import-preview screen ends in one door into the demo
  // as the owner, the role that runs the import (docs/design/brand.md, "The
  // builder's note"). Its own tag because a reader who opened the demo from
  // the screen itself is a different moment from one who did not find their
  // system in the list above it.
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
  // `/hello`, the page the cold email links to. Its hero offers
  // the reply and the call; its close adds the demo. Split by position for the
  // reason above. A visit to the page is the email's tap: the Vercel
  // `<Analytics />` page view of `/hello` counts it, and these tags say what
  // the reader did next (a demo entry in the Monday digest, a call booking's
  // `utm_content`).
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
 * A switching guide contributes one tag per registered incumbent. Those slugs
 * are data (`migration-guides.ts`), not literals a page hand-types, so they
 * widen the type rather than enumerating it — `guideSource` is the only way to
 * build one, and the route has already 404'd an unregistered slug before any
 * page can ask for its tag.
 *
 * A feature page contributes its tags the same way, one per page and position
 * (`featureSource`): which feature a shop owner opened the demo from is the
 * question the feature pages exist to answer, so they are never folded into
 * one `product` bucket.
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

/**
 * A feature page's doors, by position: the hero pair is the page's own tag,
 * `close` is the closing band's pair. Split for the reason the file comment
 * gives: a reader who moved at the screen is a different moment from one who
 * read the questions and the limits first.
 */
export type FeaturePosition = "close";

const FIXED = new Set<string>(FIXED_SOURCES);

/** The funnel tag for one switching guide, from the slug the route validated. */
export function guideSource(slug: string, position?: GuidePosition): FunnelSource {
  return `switching-${slug}${position ? `-${position}` : ""}`;
}

/** The funnel tag for one feature page's doors, from the registry's own slug. */
export function featureSource(slug: FeaturePageSlug, position?: FeaturePosition): FunnelSource {
  return position ? `feature-${slug}-${position}` : `feature-${slug}`;
}

const FEATURE_SOURCES = new Set<string>(
  FEATURE_PAGE_SLUGS.flatMap((slug) => [featureSource(slug), featureSource(slug, "close")]),
);

/**
 * Normalize a funnel tag that arrived from the visitor's own request — a query
 * string or a posted form field. Only tags this file knows about survive;
 * everything else becomes "unknown" rather than entering the event stream as
 * its own property.
 */
export function eventSource(value: unknown): FunnelSource | "unknown" {
  if (typeof value !== "string") return "unknown";
  const known = FIXED.has(value) || FEATURE_SOURCES.has(value) || guideOfSource(value) !== null;
  return known ? (value as FunnelSource) : "unknown";
}

/**
 * The switching guide a tag came from, at any of its positions, or null. The
 * set-up form reads it off `?from=` to preselect the system a reader arrived
 * from; only a registered guide's own tags match.
 */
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

/**
 * The "Get set up" door: the set-up form, carrying the tag of the page whose
 * door it is so the request it produces can be read per surface. The tag rides
 * the query string and the form posts it back; `eventSource` clamps whatever
 * arrives, so a hand-edited link opens no bucket of its own.
 */
export function setUpHref(source: FunnelSource): string {
  return `${SET_UP_PATH}?from=${source}`;
}

/** The founder's scheduling page: a 20-minute call. */
const CALL_URL = "https://calendar.app.google/weoxPQBhbZDviHCp9";

/**
 * The "Book a 20-minute call" door: the scheduling page, carrying the tag of the door that sent
 * the reader as `utm_content` so the booking can be read per page. Only pages that say they offer
 * a call (`/pricing`, `/about`) render it.
 */
export function callHref(source: FunnelSource): string {
  return `${CALL_URL}?utm_source=dive.day&utm_content=${source}`;
}

/**
 * The "see a diver's booking page" link's destination — the third door out of
 * a marketing CTA, alongside the demo and the set-up form. Tagged the same way
 * the demo form tags its own; the query string needs no companion custom event
 * because the Vercel `<Analytics />` page view it produces already carries it.
 * Takes the shop slug rather than assuming the demo shop, so a server
 * component supplies `DEMO_SHOP_SLUG` and this file — reachable from a client
 * component — never imports `src/db`.
 */
export function scheduleAttributionHref(shopSlug: string, source: FunnelSource): string {
  return `${publicSchedulePath(shopSlug)}?from=${source}`;
}

/**
 * The two doors onto the switching surface: the hub, which forks to the
 * incumbent guides and the spreadsheet path, and the spreadsheet guide itself.
 * A union rather than a free path because the question these tags answer is
 * which of the two a reader takes — a third destination is a deliberate edit
 * here, not a string a page invents.
 *
 * A switching page retags its own demo/trial CTAs with its own source, so the
 * hop *into* it can only be attributed on the way in: the query string this
 * builds rides the Vercel `<Analytics />` page view, the same way
 * `scheduleAttributionHref` carries the diver-preview link's tag.
 */
export type SwitchingDestination = "/switching" | "/switching/spreadsheet";

/**
 * `hash` lands the reader on the part of the guide the link's own words point
 * at — the homepage's "Your spreadsheet, column by column" opens two to three
 * screens above the column table it names unless it says `#columns`. It is
 * built here rather than at the call site so the ordering can only be right:
 * a fragment goes *after* the query string, and `"/switching/spreadsheet#columns?from=…"`
 * is a URL whose `?from=` is part of the fragment and never reaches analytics.
 * The fragment is our own literal, never anything off a request.
 */
export function switchingHref(
  destination: SwitchingDestination,
  source: FunnelSource,
  hash?: string,
): string {
  return `${destination}?from=${source}${hash ? `#${hash}` : ""}`;
}
