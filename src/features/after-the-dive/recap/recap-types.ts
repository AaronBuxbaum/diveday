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
  /**
   * The first name of the diver who shared it with the boat, on a photo that
   * is not this diver's own; absent on their own photos and the crew's. Only
   * the first name: the recap is a forwardable page, and the boat already knew
   * each other by it.
   */
  sharedBy?: string;
  /** This diver's own photo, shared with the boat at upload. */
  sharedWithBoat?: boolean;
};

/**
 * The post-trip recap: one reading of the day per diver per trip, generated
 * from the same source-of-truth trip and dive-site data the staff and booking
 * surfaces use. This is brainstorm C's "word-of-mouth window, weaponized" — the
 * highest-leverage marketing moment a shop has is the hours after a great dive,
 * and today it's unused.
 *
 * Since slice 7d it is not a page of its own: it is the thread's **after-state**
 * (`src/app/(token)/ready/[token]/_components/AfterState.tsx`), which `/recap/[token]`
 * renders from its own signed booking token and `/ready/[token]` renders from
 * the diver's own readiness link once the day is over. `sendDueRecaps`
 * delivers the `/recap` link no earlier than four hours after the trip ends.
 */

/**
 * A site the day visited, as the recap names it — which is the name and
 * nothing else.
 *
 * It used to carry six more fields. `locationName`, `marineLife` and the two
 * forecast coordinates fed `RecapMap`, the stylized boat-track drawing slice
 * 7d deleted; `maxDepthMeters` and `depthRange` fed a depth line the same
 * slice's review pass took off the after-state, because a depth *performed* is
 * the diver's to write and a divemaster's to countersign rather than a
 * property of the reef. Both went dead where they were *rendered* rather than
 * where they were read, so nothing failed and the projection kept copying them
 * (issue #1120, H-20260815-no-legacy). `AfterState.test.tsx` now refuses a seventh at
 * compile time, beside the paragraph explaining why.
 */
export type RecapSite = {
  name: string;
};

export type RecapPageData = {
  conservation: ConservationFact[];
  shop: {
    /**
     * The shop this booking belongs to. Carried so the thread's after-state
     * can ask one more question of the same tenant — "what is your next public
     * departure?" — without re-resolving the shop from its slug (ADR
     * 20260827-the-divers-thread, decision 4).
     */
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
    /** Whether the shop asks for DiveDay star ratings (`shops.reviews_enabled`). */
    reviewsEnabled: boolean;
    /** Whether the recap offers a "bring a buddy" link (`shops.buddy_links_enabled`). */
    buddyLinksEnabled: boolean;
    /**
     * Whether the recap takes and shows photos (`shops.diver_photos_enabled`).
     * Off, `photos` below is empty and the page draws no photo door.
     */
    diverPhotosEnabled: boolean;
    /** The Features switches the after-state's one "what's next" row reads (issue #4328). */
    coursesEnabled: boolean;
    divePackagesEnabled: boolean;
    /**
     * The shop's measurement settings, so the recap's conditions tiles read in
     * the units the shop actually works in (src/lib/sites/depth-units.ts,
     * src/lib/sites/temperature-units.ts). Two independent settings, not one — a
     * shop can publish feet and Celsius. Storage stays metric either way.
     */
    depthUnit: DepthUnit;
    temperatureUnit: TemperatureUnit;
    /**
     * The shop's brand, so the thread's after-state wears it the way the
     * storefront does — the recap is the shop's postcard (ADR
     * 20260901-diveday-reimagined, slice 13i). Null means DiveDay's own tokens.
     */
    brandColor: string | null;
    brandDisplayFont: BrandDisplayFontCode | null;
  };
  /**
   * **The course this departure taught, and what the shop recorded for it**
   * (issues #1196 and #1205). Null on an ordinary charter, which is most of
   * them, and then nothing about courses renders at all.
   *
   * `certification` is populated from exactly one shape of row — issued by
   * this shop, from *this* departure, and verified — and from nothing else.
   * A self-declared card, a pending one, an imported one, and a verified one
   * issued from another trip all leave it null, and the recap then says
   * plainly that no certification was recorded rather than implying one.
   */
  course: {
    title: string;
    nextStep: { words: string; byName: string | null } | null;
    certification: { level: CertificationLevel; issuedAt: Date } | null;
  } | null;
  trip: {
    /**
     * **Server-side only, and it must stay that way.** The next-dive card's
     * candidate filter needs the departure that just sailed so it never offers
     * it back (`nextDiveForBooking`), and the pulse's booking scope needs
     * nothing else. Neither this nor `courseId`, `lensId` nor `personId` below may reach
     * `AfterStateProps`: this page is reached by a bearer URL, and the props are
     * client-visible — so `buildAfterStateProps` names every prop it passes
     * explicitly rather than spreading `data` into the object.
     */
    id: string;
    title: string;
    /**
     * The course row's own id, for the next dive's `course_next_session` rule.
     * Server-side only. The course's *title* is not here: it belongs to the
     * `course` block above, which the recap's own course beat reads.
     */
    courseId: string | null;
    /**
     * The shop's own word for this kind of day (`trips.lens_id`), for the next
     * dive's `same_lens` rule. Server-side only, like `courseId` above — an id
     * the ranker compares, never a word anything renders from here.
     */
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
  /**
   * The departure's crew as the review's "thank someone" menu offers them
   * (loop 5, row 6): a `crewThanksChoice` and the name the recap already
   * prints under Crew. The choice names who a thanks is for without handing a
   * recap link holder a staff person id (#3912); the writer resolves it
   * against this departure's crew, so a crafted post names no one else.
   */
  crewChoices: Array<{ choice: string; name: string }>;
  sites: RecapSite[];
  /**
   * Where the day went against where it meant to go, or **null** when it went
   * to plan — which is the ordinary answer and renders nothing at all.
   *
   * `sites` above is the published plan and stays that way; this is the only
   * thing on the page that has read `executed_dives`. See
   * `src/features/after-the-dive/dive-record.ts` for what counts as a difference (issue #1191).
   */
  diveRecord: DiveRecordComparison | null;
  /**
   * When this diver may fly, or null when nothing on the record can honestly
   * say (a boat not yet home by the buffer, no exit recorded for the last
   * dive) — `src/lib/safety/fly-safe.ts`, issue #1425. Read here, beside the same
   * `executed_dives` rows `diveRecord` compares, so both routes rendering the
   * after-state and the recap email all get the one answer. Informs; the page
   * gates nothing on it.
   */
  flySafe: FlySafeResult | null;
  /**
   * Per site the day dived, the species that site's field guide names — in the
   * shop's saved order, and only for sites that have one.
   *
   * Slugs, not words: `fieldGuideCards` turns them into copy in the reader's
   * own language at render (ADR 20260813-marine-life-is-diveday-copy). These
   * are what a site *may* hold, never what this dive did (issue #1192).
   */
  fieldGuide: { siteName: string; rows: { id: string; catalogSlug: string | null }[] }[];
  /**
   * **What the crew actually saw**, in dive order, deduped — the other half of
   * the sentence `fieldGuide` starts (issue #1190, delight report D30).
   *
   * The two draw from the same catalog and mean opposite things: one is the
   * shop's standing claim about a reef, this is a person saying they saw it,
   * once, on this day. Empty is the ordinary state and renders nothing. Nothing
   * here is ever inferred from the guide above — that inference is exactly what
   * D30's boundary rules out, and it is why they are separate fields rather
   * than one field with a flag.
   */
  observedSpecies: string[];
  /** The booking this recap belongs to — the scope an uploaded photo attaches to. */
  bookingId: string;
  /**
   * Whose day this was. **Server-side only** — see `trip.id` above: it is read
   * by the next dive's admission filter and by nothing that renders.
   */
  personId: string;
  /**
   * **What the shop saw of this diver on the day**, for the logbook sheet's
   * signature line (reviews of #2745). Server-side only, like `personId`:
   * `buildAfterStateProps` turns it into one yes/no. `boardedAtRollCall` is the
   * departure roll call's `boarded` after the late-boarding correction;
   * `arrivedAtDesk` is the desk's standing `arrived` sighting (seen, not dived).
   * Read with the recap's own row and dock read, not on their own.
   */
  seenThatDay: { boardedAtRollCall: boolean; arrivedAtDesk: boolean };
  /** A short crew-authored note for this trip, or null when the crew wrote none. */
  shoutout: string | null;
  /** The diver's own uploaded photos, newest first. */
  photos: RecapPhotoView[];
  /** True when the shop's own Stripe account can take a tip charge right now. */
  canTip: boolean;
  /**
   * The shop's own currency (`shops.currency`, e.g. "usd"), for the tip
   * presets' label/symbol. Task 60 read the connected Stripe account's
   * `default_currency` here; task 35 moved it to the shop setting so the tip
   * is quoted in the same currency as the trip the diver just paid for
   * (docs ADR 20260731-shop-currency).
   */
  currency: ShopCurrency;
  /** The most recent tip attempt for this booking, if any — drives the tip panel's state. */
  tip: {
    status: "pending" | "paid" | "expired";
    amountCents: number;
    checkoutUrl: string | null;
  } | null;
  /** How many dive days this diver has with this shop, merging native bookings and imported visits. */
  visitCount: number;
};

/** How many photos one booking may attach — a memory strip, not a media host. */
export const MAX_RECAP_PHOTOS_PER_BOOKING = 12;

/** A close-out album is a memory strip, not a general-purpose media library. */
export const MAX_CREW_RECAP_PHOTOS_PER_TRIP = 24;

/**
 * Server-side caption bound. The upload form caps at this length client-side, but
 * the endpoint is public (token-auth), so the real cap lives here: an untrusted
 * caller's caption is truncated, never stored unbounded.
 */
export const MAX_RECAP_CAPTION_LENGTH = 140;

/**
 * The shop behind a dead recap link — its own published name and the contact
 * details it already publishes, and nothing else.
 */
export type DeadRecapShop = Pick<
  Shop,
  "name" | "slug" | "contactEmail" | "contactPhone" | "defaultLocale"
>;
