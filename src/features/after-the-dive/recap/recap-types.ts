import type { Shop } from "@/db/schema/index";
import type { DiveRecordComparison } from "@/features/after-the-dive/dive-record";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import type { ShopCurrency } from "@/lib/money/money";
import type { FlySafeResult } from "@/lib/safety/fly-safe";
import type { BrandDisplayFontCode } from "@/lib/shop-setup/brand";
import type { ConservationFact } from "@/lib/sites/conservation";
import type { DepthUnit } from "@/lib/sites/depth-units";
import type { TemperatureUnit } from "@/lib/sites/temperature-units";

/**
 * A photo as the recap page renders it: the diver's own, the crew's, or one
 * another diver on the same boat chose to share (H-20261014-share-photo-with-boat).
 */
export type RecapPhotoView = {
  id: string;
  imageUrl: string;
  caption: string | null;
  /** First name only of the diver who shared it: the recap is a forwardable page. */
  sharedBy?: string;
  /** This diver's own photo, shared with the boat at upload. */
  sharedWithBoat?: boolean;
};

/**
 * The site's name and nothing else: a depth performed is the diver's record, not
 * the reef's. `DiveRecord.test.tsx` refuses any other field at compile time.
 */
export type RecapSite = {
  name: string;
};

export type RecapPageData = {
  conservation: ConservationFact[];
  shop: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
    timezone: string;
    defaultLocale: string;
    contactEmail: string | null;
    contactPhone: string | null;
    /** Where a "leave us a review" link sends the diver, or null when the shop hasn't set one. */
    reviewUrl: string | null;
    reviewsEnabled: boolean;
    buddyLinksEnabled: boolean;
    /** Off, `photos` below is empty and the page draws no photo door. */
    diverPhotosEnabled: boolean;
    /** The Features switches the after-state's one "what's next" row reads. */
    coursesEnabled: boolean;
    divePackagesEnabled: boolean;
    depthUnit: DepthUnit;
    temperatureUnit: TemperatureUnit;
    /** Null means DiveDay's own tokens. */
    brandColor: string | null;
    brandDisplayFont: BrandDisplayFontCode | null;
  };
  /**
   * Null on an ordinary charter. `certification` is only ever a verified card
   * this shop issued from *this* departure; anything else leaves it null.
   */
  course: {
    title: string;
    nextStep: { words: string; byName: string | null } | null;
    certification: { level: CertificationLevel; issuedAt: Date } | null;
  } | null;
  trip: {
    /**
     * Server-side only, like `courseId`, `lensId` and `personId`: the props are
     * client-visible on a bearer URL, so `buildAfterStateProps` never spreads `data`.
     */
    id: string;
    title: string;
    /** For the next dive's `course_next_session` rule. Server-side only. */
    courseId: string | null;
    /** For the next dive's `same_lens` rule. Server-side only. */
    lensId: string | null;
    startsAt: Date;
    endsAt: Date;
    plannedDives: number;
    waterTemperatureC: number | null;
    visibilityMeters: number | null;
    surfaceConditions: string | null;
    boatName: string | null;
    crew: string[];
  };
  diverName: string;
  /** A `crewThanksChoice`, so a recap link holder never sees a staff person id. */
  crewChoices: Array<{ choice: string; name: string }>;
  sites: RecapSite[];
  /** Null when the day went to plan; `sites` above stays the published plan. */
  diveRecord: DiveRecordComparison | null;
  /** Null when the record cannot honestly say. Informs; nothing is gated on it. */
  flySafe: FlySafeResult | null;
  /**
   * Slugs, turned into copy at render (ADR 20260813-marine-life-is-diveday-copy).
   * What a site *may* hold, never what this dive did.
   */
  fieldGuide: { siteName: string; rows: { id: string; catalogSlug: string | null }[] }[];
  /** What the crew actually saw; never inferred from `fieldGuide` above. */
  observedSpecies: string[];
  bookingId: string;
  /** Server-side only — see `trip.id` above. */
  personId: string;
  /**
   * Server-side only: `buildAfterStateProps` turns it into one yes/no for the
   * logbook sheet's signature line.
   */
  seenThatDay: { boardedAtRollCall: boolean; arrivedAtDesk: boolean };
  shoutout: string | null;
  /** The diver's own uploaded photos, newest first. */
  photos: RecapPhotoView[];
  canTip: boolean;
  /** `shops.currency`, not the Stripe account's `default_currency` (ADR 20260731-shop-currency). */
  currency: ShopCurrency;
  tip: {
    status: "pending" | "paid" | "expired";
    amountCents: number;
    checkoutUrl: string | null;
  } | null;
  /** How many dive days this diver has with this shop, merging native bookings and imported visits. */
  visitCount: number;
};

export const MAX_RECAP_PHOTOS_PER_BOOKING = 12;

export const MAX_CREW_RECAP_PHOTOS_PER_TRIP = 24;

/** The real cap: the token-auth endpoint truncates an untrusted caller's caption. */
export const MAX_RECAP_CAPTION_LENGTH = 140;

/**
 * The shop behind a dead recap link — its own published name and the contact
 * details it already publishes, and nothing else.
 */
export type DeadRecapShop = Pick<
  Shop,
  "name" | "slug" | "contactEmail" | "contactPhone" | "defaultLocale"
>;
