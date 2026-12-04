import type { DiverMessageKey } from "@/i18n/messages";
import type { FeaturePageKey } from "@/lib/public-site/feature-pages";
import { openGraphSite, sharedLinkCardImage } from "@/lib/public-site/site-metadata";

/**
 * Public-facing product claims, as message-bundle *keys* — never words. The
 * homepage, product, and pricing pages resolve these through the request
 * locale's `diverTranslator`, so every claim renders in the visitor's own
 * language and the pages always describe the same product. Keep claims
 * constrained to workflows that are available in DiveDay today; the words
 * themselves live in `src/i18n/locales/<locale>/content/marketing.json`
 * under `marketing.price`, `marketing.export`, and `marketing.capabilities` — edit
 * every locale together.
 *
 * This file holds structure (grouping, ordering, the price figure), following
 * the same keys-not-copy pattern as `src/lib/demo/demo-roles.ts`: `src/lib`
 * returns codes, the UI picks the words (ADR 20260731-domain-layer-copy-leaks).
 */

/**
 * The Open Graph fields every marketing page needs and cannot inherit:
 * `openGraphSite` (see `src/lib/public-site/site-metadata.ts` for why a page-level
 * `openGraph` block drops it) plus the shared link card itself.
 *
 * **Every marketing page spreads this, `/` included.** It used to be every
 * page *except* `/`, because the card was `src/app/opengraph-image.tsx` and
 * file-based image metadata is collected per segment, so Next re-attached it to
 * the root segment's own page for free. The card is now a route handler
 * (`src/app/link-card/route.tsx`, issue #1709) precisely so that it is attached
 * to nothing, which means `/` has to name it like every other page — a
 * page-level `openGraph` block replaces the root layout's rather than merging
 * into it.
 *
 * Setting it explicitly is safe either way — if a field would have been
 * inherited, restating it changes nothing.
 */
export const sharedLinkCard = {
  ...openGraphSite,
  images: [sharedLinkCardImage],
};

/**
 * The price itself is the one figure that stays here — H-20260724-public-founding-shop-price requires exactly
 * one source for the number, and a currency amount is not language. Every
 * word around it resolves from `marketing.price.*` in the bundles.
 */
export const earlyAccessPrice = {
  price: "$99", // i18n-exempt: currency figure, the H-20260724-public-founding-shop-price single source — never restate elsewhere
  nameKey: "marketing.price.name",
  cadenceKey: "marketing.price.cadence",
  // The two `/pricing` notes that add to the invoice and trial: shipped
  // storefront and embeds, plus the owner-authorized website built to order
  // (H-20260901-canvas-direction-brand/H-20261025-built-order-website-priced, docs/product/marketing.md). The latter is a person's offer,
  // never a turnaround time or page count.
  includedKeys: ["marketing.price.item3", "marketing.price.item7"],
} as const satisfies {
  price: string;
  nameKey: DiverMessageKey;
  cadenceKey: DiverMessageKey;
  includedKeys: readonly DiverMessageKey[];
};

/** One sentence for the percentage offer wherever a public page states the fee. */
export const marketingFee = {
  summaryKey: "marketing.price.receivedMoneyFee",
} as const satisfies { summaryKey: DiverMessageKey };

/**
 * The bare amount inside `earlyAccessPrice.price`, for structured data that
 * needs a number (JSON-LD offers). Derived here so the figure still has exactly
 * one source; never restate it as a literal.
 */
export const earlyAccessPriceAmount = earlyAccessPrice.price.replace(/[^\d.]/g, "");

/**
 * The full-shop export claim, shared across the marketing surfaces so they can
 * never drift apart: the pricing data-exit FAQ renders `claimKey` + `termsKey`;
 * the home export band renders the same claim and terms together. Contents verified against src/lib/records/export.ts; keep every
 * locale's rendering of these keys in sync with the bundle.
 */
export const fullShopExport = {
  claimKey: "marketing.export.claim",
  termsKey: "marketing.export.terms",
} as const satisfies { claimKey: DiverMessageKey; termsKey: DiverMessageKey };

/**
 * The continuity promise: what a shop gets if DiveDay itself shuts down. An
 * authorized service commitment, not a product feature (H-20261007-continuity-promise, Aaron Buxbaum,
 * 2026-10-07: "We can publish that exact promise"), so its words are not
 * edited without the product owner. It rests on mechanisms that ship: the
 * one-ZIP export above and the weekly scheduled backup to the shop's own
 * bucket (`src/features/records/backup-export/`). Rendered on `/pricing` (the
 * `faq.shutdown` answer); `src/lib/public-site/marketing.test.ts`
 * pins the exact promise in every locale.
 */
export const continuityPromise = {
  claimKey: "marketing.export.continuity",
} as const satisfies { claimKey: DiverMessageKey };

/**
 * The homepage's records band and switching guides share one mid-season
 * promise. Its key stays in `guides.shared.cutover.*` because the homepage
 * sentence compresses steps 1, 3 and 4; keeping both in one bundle namespace
 * prevents them drifting apart. The guides use the steps without repeating
 * the summary beside them.
 */
export const midSeasonCutover = {
  claimKey: "marketing.guides.shared.cutover.midSeason",
} as const satisfies { claimKey: DiverMessageKey };

/**
 * The groups of the index that belong to no single feature page: the diver
 * record, running the shop, and the records a shop takes with it. The hub
 * lists them, in this order, after the directory's phases ("Running the
 * shop"), and its skeleton draws a row for each off this same list.
 */
export const hubOnlyCapabilityGroups = ["divers", "shop", "records"] as const;

/**
 * A group of the index: one per feature page, keyed by the page's own key
 * (`src/lib/public-site/feature-pages.ts`), plus the hub-only groups above.
 */
export type CapabilityGroupId = FeaturePageKey | (typeof hubOnlyCapabilityGroups)[number];

export interface CapabilityAreaKeys {
  id: CapabilityGroupId;
  /**
   * A feature page's group is titled with the page's own name
   * (`marketing.featurePages.<key>.name`), so the index and the page it links
   * to can never call the same job two things.
   */
  title: DiverMessageKey;
  items: readonly DiverMessageKey[];
}

/**
 * The whole shipped surface, by the job it does — the reference list on
 * `/product` for a buyer who has read the story and now wants the list, and
 * the "What’s in it" checklist on each feature page.
 *
 * Every line is a workflow shipped today (docs/product/marketing.md,
 * shipped-only). When a slice ships, it belongs here as well as in
 * docs/product/shipped.md; when a claim here stops being true, it comes out.
 * Deliberately plain: this is the list people scan with a competitor's page
 * open beside it, and it earns nothing by being written like the bands above
 * it.
 *
 * **This is the full inventory, not a highlight reel.** List each shipped
 * workflow once, in the buyer's words, under the feature page where a shop
 * would look for it. Keep every claim accurate to the product and remove it
 * when it stops being true.
 */
export const productCapabilityIndex: readonly CapabilityAreaKeys[] = [
  {
    id: "onlineBooking",
    title: "marketing.featurePages.onlineBooking.name",
    items: [
      "marketing.capabilities.onlineBooking.item1",
      "marketing.capabilities.onlineBooking.item2",
      "marketing.capabilities.onlineBooking.item3",
      "marketing.capabilities.onlineBooking.item4",
      "marketing.capabilities.onlineBooking.item5",
      "marketing.capabilities.onlineBooking.item6",
      "marketing.capabilities.onlineBooking.item7",
      "marketing.capabilities.onlineBooking.item8",
      "marketing.capabilities.onlineBooking.item9",
      "marketing.capabilities.onlineBooking.item10",
      "marketing.capabilities.onlineBooking.item11",
    ],
  },
  {
    id: "website",
    title: "marketing.featurePages.website.name",
    items: [
      "marketing.capabilities.website.item1",
      "marketing.capabilities.website.item2",
      "marketing.capabilities.website.item3",
      "marketing.capabilities.website.item4",
      "marketing.capabilities.website.item5",
      "marketing.capabilities.website.item6",
      "marketing.capabilities.website.item7",
      "marketing.capabilities.website.item8",
      "marketing.capabilities.website.item9",
      "marketing.capabilities.website.item10",
    ],
  },
  {
    id: "waivers",
    title: "marketing.featurePages.waivers.name",
    items: [
      "marketing.capabilities.waivers.item1",
      "marketing.capabilities.waivers.item2",
      "marketing.capabilities.waivers.item3",
      "marketing.capabilities.waivers.item4",
      "marketing.capabilities.waivers.item5",
      "marketing.capabilities.waivers.item6",
      "marketing.capabilities.waivers.item7",
      "marketing.capabilities.waivers.item8",
      "marketing.capabilities.waivers.item9",
    ],
  },
  {
    id: "certifications",
    title: "marketing.featurePages.certifications.name",
    items: [
      "marketing.capabilities.certifications.item1",
      "marketing.capabilities.certifications.item2",
      "marketing.capabilities.certifications.item3",
      "marketing.capabilities.certifications.item4",
      "marketing.capabilities.certifications.item5",
      "marketing.capabilities.certifications.item6",
      "marketing.capabilities.certifications.item7",
      "marketing.capabilities.certifications.item8",
      "marketing.capabilities.certifications.item9",
      "marketing.capabilities.certifications.item10",
    ],
  },
  {
    id: "messages",
    title: "marketing.featurePages.messages.name",
    items: [
      "marketing.capabilities.messages.item1",
      "marketing.capabilities.messages.item2",
      "marketing.capabilities.messages.item3",
      "marketing.capabilities.messages.item4",
      "marketing.capabilities.messages.item5",
      "marketing.capabilities.messages.item6",
      "marketing.capabilities.messages.item7",
      "marketing.capabilities.messages.item8",
    ],
  },
  {
    id: "checkIn",
    title: "marketing.featurePages.checkIn.name",
    items: [
      "marketing.capabilities.checkIn.item1",
      "marketing.capabilities.checkIn.item2",
      "marketing.capabilities.checkIn.item3",
      "marketing.capabilities.checkIn.item4",
      "marketing.capabilities.checkIn.item5",
      "marketing.capabilities.checkIn.item6",
      "marketing.capabilities.checkIn.item7",
      "marketing.capabilities.checkIn.item8",
      "marketing.capabilities.checkIn.item9",
      "marketing.capabilities.checkIn.item10",
    ],
  },
  {
    id: "boatManifest",
    title: "marketing.featurePages.boatManifest.name",
    items: [
      "marketing.capabilities.boatManifest.item1",
      "marketing.capabilities.boatManifest.item2",
      "marketing.capabilities.boatManifest.item3",
      "marketing.capabilities.boatManifest.item4",
      "marketing.capabilities.boatManifest.item5",
      "marketing.capabilities.boatManifest.item6",
      "marketing.capabilities.boatManifest.item7",
      "marketing.capabilities.boatManifest.item8",
      "marketing.capabilities.boatManifest.item9",
      "marketing.capabilities.boatManifest.item10",
      "marketing.capabilities.boatManifest.item11",
      "marketing.capabilities.boatManifest.item12",
    ],
  },
  {
    id: "recap",
    title: "marketing.featurePages.recap.name",
    items: [
      "marketing.capabilities.recap.item1",
      "marketing.capabilities.recap.item2",
      "marketing.capabilities.recap.item3",
      "marketing.capabilities.recap.item4",
      "marketing.capabilities.recap.item5",
      "marketing.capabilities.recap.item6",
      "marketing.capabilities.recap.item7",
      "marketing.capabilities.recap.item8",
    ],
  },
  {
    id: "diveSites",
    title: "marketing.featurePages.diveSites.name",
    items: [
      "marketing.capabilities.diveSites.item1",
      "marketing.capabilities.diveSites.item2",
      "marketing.capabilities.diveSites.item3",
      "marketing.capabilities.diveSites.item4",
      "marketing.capabilities.diveSites.item5",
      "marketing.capabilities.diveSites.item6",
      "marketing.capabilities.diveSites.item7",
      "marketing.capabilities.diveSites.item8",
      "marketing.capabilities.diveSites.item9",
    ],
  },
  {
    id: "rentalGear",
    title: "marketing.featurePages.rentalGear.name",
    items: [
      "marketing.capabilities.rentalGear.item1",
      "marketing.capabilities.rentalGear.item2",
      "marketing.capabilities.rentalGear.item3",
      "marketing.capabilities.rentalGear.item4",
      "marketing.capabilities.rentalGear.item5",
      "marketing.capabilities.rentalGear.item6",
      "marketing.capabilities.rentalGear.item7",
      "marketing.capabilities.rentalGear.item8",
      "marketing.capabilities.rentalGear.item9",
      "marketing.capabilities.rentalGear.item10",
      "marketing.capabilities.rentalGear.item11",
      "marketing.capabilities.rentalGear.item12",
      "marketing.capabilities.rentalGear.item13",
      "marketing.capabilities.rentalGear.item14",
      "marketing.capabilities.rentalGear.item15",
      "marketing.capabilities.rentalGear.item16",
    ],
  },
  {
    id: "reviews",
    title: "marketing.featurePages.reviews.name",
    items: [
      "marketing.capabilities.reviews.item1",
      "marketing.capabilities.reviews.item2",
      "marketing.capabilities.reviews.item3",
      "marketing.capabilities.reviews.item4",
      "marketing.capabilities.reviews.item5",
      "marketing.capabilities.reviews.item6",
    ],
  },
  {
    id: "schedule",
    title: "marketing.featurePages.schedule.name",
    items: [
      "marketing.capabilities.schedule.item1",
      "marketing.capabilities.schedule.item2",
      "marketing.capabilities.schedule.item3",
      "marketing.capabilities.schedule.item4",
      "marketing.capabilities.schedule.item5",
      "marketing.capabilities.schedule.item6",
      "marketing.capabilities.schedule.item7",
      "marketing.capabilities.schedule.item8",
      "marketing.capabilities.schedule.item9",
      "marketing.capabilities.schedule.item10",
      "marketing.capabilities.schedule.item11",
      "marketing.capabilities.schedule.item12",
    ],
  },
  {
    id: "courses",
    title: "marketing.featurePages.courses.name",
    items: [
      "marketing.capabilities.courses.item1",
      "marketing.capabilities.courses.item2",
      "marketing.capabilities.courses.item3",
      "marketing.capabilities.courses.item4",
      "marketing.capabilities.courses.item5",
      "marketing.capabilities.courses.item6",
      "marketing.capabilities.courses.item7",
      "marketing.capabilities.courses.item8",
      "marketing.capabilities.courses.item9",
      "marketing.capabilities.courses.item10",
      "marketing.capabilities.courses.item11",
      "marketing.capabilities.courses.item12",
      "marketing.capabilities.courses.item13",
    ],
  },
  {
    id: "payments",
    title: "marketing.featurePages.payments.name",
    items: [
      "marketing.capabilities.payments.item1",
      "marketing.capabilities.payments.item2",
      "marketing.capabilities.payments.item3",
      "marketing.capabilities.payments.item4",
      "marketing.capabilities.payments.item5",
      "marketing.capabilities.payments.item6",
      "marketing.capabilities.payments.item7",
      "marketing.capabilities.payments.item8",
      "marketing.capabilities.payments.item9",
      "marketing.capabilities.payments.item10",
      "marketing.capabilities.payments.item11",
    ],
  },
  {
    id: "divers",
    title: "marketing.capabilities.divers.title",
    items: [
      "marketing.capabilities.divers.item1",
      "marketing.capabilities.divers.item2",
      "marketing.capabilities.divers.item3",
      "marketing.capabilities.divers.item4",
      "marketing.capabilities.divers.item5",
      "marketing.capabilities.divers.item6",
    ],
  },
  {
    id: "shop",
    title: "marketing.capabilities.shop.title",
    items: [
      "marketing.capabilities.shop.item1",
      "marketing.capabilities.shop.item2",
      "marketing.capabilities.shop.item3",
      "marketing.capabilities.shop.item4",
      "marketing.capabilities.shop.item5",
      "marketing.capabilities.shop.item6",
      "marketing.capabilities.shop.item7",
      "marketing.capabilities.shop.item8",
      "marketing.capabilities.shop.item9",
      "marketing.capabilities.shop.item10",
      "marketing.capabilities.shop.item11",
      "marketing.capabilities.shop.item12",
    ],
  },
  {
    id: "records",
    title: "marketing.capabilities.records.title",
    items: [
      "marketing.capabilities.records.item1",
      "marketing.capabilities.records.item2",
      "marketing.capabilities.records.item3",
      "marketing.capabilities.records.item4",
      "marketing.capabilities.records.item5",
      "marketing.capabilities.records.item6",
      "marketing.capabilities.records.item7",
      "marketing.capabilities.records.item8",
      "marketing.capabilities.records.item9",
    ],
  },
] as const;

const CAPABILITY_GROUPS = new Map<CapabilityGroupId, CapabilityAreaKeys>(
  productCapabilityIndex.map((group) => [group.id, group]),
);

/** One group of the index, by its id; a feature page reads its own this way. */
export function capabilityGroup(id: CapabilityGroupId): CapabilityAreaKeys {
  const group = CAPABILITY_GROUPS.get(id);
  if (!group) throw new Error(`no capability group: ${id}`);
  return group;
}
