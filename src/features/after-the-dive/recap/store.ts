import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { queueAndAttemptMediaDeletion } from "@/db/media-deletions";
import {
  getTripWithBooked,
  listTripDives,
  liveTrip,
  notRehearsal,
  seatNotCancelled,
  tripCrewByTrip,
} from "@/db/trips";
import { crewThanksChoice } from "@/features/after-the-dive/crew-thanks-choice";
import { satOutDives } from "@/features/after-the-dive/dive-participation";
import {
  compareDiveRecord,
  type DiveRecordComparison,
} from "@/features/after-the-dive/dive-record";
import { tripsWithSomebodyMissing } from "@/features/boarding/roll-call-gaps";
import { leftAtTheDock } from "@/features/bookings/seat-ladder";
import { getBoatForHistory } from "@/features/crew-and-boats/boats";
import { shopClock } from "@/features/day/shop-clock";
import { tripConservationFacts } from "@/features/sites/conservation";
import { listTripSightings } from "@/features/sites/trip-sightings";
import { deskTrailSaysArrived } from "../../../db/arrival-provenance";
import { loadActiveStaffRoles } from "../../../db/authz";
import { bookingAddress, bookingRecipient } from "../../../db/booking-address";
import { levelCardLevel } from "../../../db/card-columns";
import { refreshCheckoutFromStripe } from "../../../db/checkouts";
import type { AppDb, DbExecutor } from "../../../db/client";
import { issuePersonCourtesyEmailUnsubscribeToken } from "../../../db/courtesy-email";
import { numberedDiveDay } from "../../../db/dive-days";
import { listSiteFieldGuides } from "../../../db/dive-sites";
import { diveDaysBefore, listExecutedDives } from "../../../db/executed-dives";
import {
  departureRollCallTakenTripIds,
  listAfterDiveRollCallByTrip,
  listDepartureRollCallByTrip,
} from "../../../db/manifests";
import {
  notificationProviderForDb,
  recordNotificationDelivery,
  sendNotificationBatch,
} from "../../../db/notifications";
import { queryAll, queryBatches } from "../../../db/query-helpers";
import {
  bookings,
  cards,
  notificationDeliveries,
  people,
  priorVisits,
  recapPhotos,
  type Shop,
  shops,
  tripRecapPhotos,
  trips,
} from "../../../db/schema/index";
import { stopListedSmsProvider } from "../../../db/sms-opt-outs";
import { canAcceptPayments, getShopStripeAccount } from "../../../db/stripe-accounts";
import { getLatestTipForBooking } from "../../../db/tips";

import { whatsAppProvidersForShops } from "../../../db/whatsapp-accounts";
import { isStaff } from "../../../lib/authz";
import type { BrandDisplayFontCode } from "../../../lib/brand";
import { calendarDateInTimezone } from "../../../lib/calendar-date";
import type { CertificationLevel } from "../../../lib/certification-levels";
import { HOUR_MS, nowDate } from "../../../lib/clock";
import type { ConservationFact } from "../../../lib/conservation";
import { rungOffsetMs } from "../../../lib/departure-clock";
import type { DepthUnit } from "../../../lib/depth-units";
import { DEFAULT_FLY_SAFE_HOURS, type FlySafeResult, flySafeFrom } from "../../../lib/fly-safe";
import { type ShopCurrency, toShopCurrency } from "../../../lib/money";
import { type CourtesyProvider, sendCourtesyMessage } from "../../../lib/notifications/courtesy";
import {
  type Notification,
  type NotificationProvider,
  publicAppUrl,
  recapText,
  recipientLocale,
} from "../../../lib/notifications/index";
import {
  type SmsProvider,
  smsProviderFromEnvironment,
  smsRecipient,
} from "../../../lib/notifications/sms";
import { isDiver } from "../../../lib/participant-types";
import type { CheckoutProvider } from "../../../lib/payments/checkout";
import { firstNameOf } from "../../../lib/person-name";
import { diveDayOrdinal } from "../../../lib/prior-visits";
import { recapLinkPath } from "../../../lib/recap-links";
import type { TemperatureUnit } from "../../../lib/temperature-units";
import { autoFillRecapLine, type MarineLifeNamesIn } from "./recap-assist.store";
import { unpauseRecapAutoSendAt } from "./recap-schedule";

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
     * the units the shop actually works in (src/lib/depth-units.ts,
     * src/lib/temperature-units.ts). Two independent settings, not one — a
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
   * dive) — `src/lib/fly-safe.ts`, issue #1425. Read here, beside the same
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

export type RecapPageState =
  /** There is a recap to read: the thread's after-state. */
  | { kind: "recap"; data: RecapPageData }
  /**
   * The departure was called off and this seat was never cancelled — the
   * blow-out shape, where `callTripBlowout` cancels the trip and leaves every
   * booking active because whether each seat is refunded stays a per-booking
   * staff decision.
   */
  | { kind: "departure-cancelled"; shop: DeadRecapShop }
  /** Dead, but ours: the booking tier — name the shop, offer its hand. */
  | { kind: "dead"; shop: DeadRecapShop }
  /**
   * Somebody on this departure is "not back aboard" and nothing has retracted
   * it (`bookingsWaitingOnAMissingPerson`). Says only that the recap is not
   * ready: never why, and never anything about anybody else on the boat.
   */
  | { kind: "waiting"; shop: DeadRecapShop }
  /** The token parsed and resolved no booking at all: name nobody. */
  | { kind: "unknown" };

/**
 * **What `/recap/[token]` renders, once its signature has verified.**
 *
 * A recap token is *signed* rather than stored, so unlike the other three
 * booking capabilities there is no row to look up and no revocation — which is
 * exactly why the page used to collapse every dead cause into one bare notice
 * that named nobody. What that collapse was protecting against is a forged
 * token, and `openRecapLink` already rejects one before this function is
 * reachable: everything that gets here carries a signature DiveDay itself
 * wrote. So the split is the same one the other three booking tokens make (ADR
 * 20260827-first-light, decision 3) — a *verified* holder is a real diver on a
 * real booking and is owed the shop's name and its hand; an unverified one
 * never reaches this code.
 *
 * **What stays collapsed.** A cancelled booking and a no-show still get the
 * one sentence between them, so the failure state itself never says which
 * happened. What is split out is the *departure's* cancellation, which is not
 * a fact about the diver at all: their trip stopped running, the shop took it
 * off its public board, and "ask your dive shop for a fresh link" is advice
 * that cannot help them because no fresher link will ever exist. `/ready`
 * already says exactly this to the same diver, in the same words.
 */
export async function getRecapPageState(
  db: AppDb,
  bookingId: string,
  checkoutProvider?: CheckoutProvider,
  now: Date = nowDate(),
): Promise<RecapPageState> {
  const row = await readRecapRow(db, bookingId);
  if (!row) return { kind: "unknown" };
  const shop: DeadRecapShop = {
    name: row.shopName,
    slug: row.slug,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    defaultLocale: row.defaultLocale,
  };
  const byRow = recapClosedByRow(row);
  if (byRow) return closedRecapState(byRow, shop);
  // **The page's reads go out beside the seat checks** (code review
  // 2026-10-13b, item 32). Every one of them is a read and none is shown until
  // the gate below has said the recap is open, so a closed recap costs the
  // reads and discloses nothing; an open one, the common shape, no longer
  // waits for the gate first. Stripe is the exception and waits: it is asked
  // only for an open recap's pending tip.
  // The dock reader returns the whole departure, not just this booking. Share
  // that same read with the gallery's check of other divers' shared photos.
  // The same read answers whether the roll call put this diver aboard, for
  // the logbook sheet's signature line (reviews of #2745).
  const dock = readDockEvidence(db, [
    { booking: { id: bookingId }, shop: { id: row.shopId }, trip: { id: row.tripId } },
  ]);
  const leftAtDock = dock.then(leftAtTheDockOf);
  const [bySeat, loaded] = await Promise.all([
    recapClosedBySeat(db, row, bookingId, now, leftAtDock),
    loadRecapPageData(db, row, bookingId, dock, now),
  ]);
  if (bySeat) return closedRecapState(bySeat, shop);
  if (!loaded) return { kind: "dead", shop };
  const { latestTip } = loaded;
  // A still-pending tip's local status is a lead, not proof — a delayed or
  // missed webhook must never leave the page offering a dead Checkout link,
  // or (via a bare `?tip=paid` return-URL) reading as confirmed when Stripe
  // itself hasn't said so.
  const tip =
    latestTip?.status === "pending"
      ? await refreshCheckoutFromStripe(db, row.shopId, latestTip.id, checkoutProvider)
      : latestTip;
  return {
    kind: "recap",
    data: {
      ...loaded.data,
      tip: tip
        ? {
            status: tip.status === "completed" ? "paid" : tip.status,
            amountCents: tip.settledTotalCents ?? tip.totalCents,
            checkoutUrl: tip.checkoutUrl,
          }
        : null,
    },
  };
}

function closedRecapState(
  reason: Exclude<RecapClosedReason, "unknown">,
  shop: DeadRecapShop,
): RecapPageState {
  if (reason === "departure-cancelled") return { kind: "departure-cancelled", shop };
  if (reason === "waiting") return { kind: "waiting", shop };
  return { kind: "dead", shop };
}

/**
 * **The one row the gate and the page both start from**: the booking's tier,
 * its departure's status and the facts the page's reads key on, the diver's
 * name and the shop's published identity. One select where the gate and the
 * page each used to read the booking, and a closed page used a third to name
 * its shop. `liveTrip()` here is what makes a deleted departure `unknown`.
 */
async function readRecapRow(db: AppDb, bookingId: string) {
  const [row] = await db
    .select({
      shopId: bookings.shopId,
      tripId: bookings.tripId,
      personId: bookings.personId,
      participantType: bookings.participantType,
      status: bookings.status,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      tripStatus: trips.status,
      tripStartsAt: trips.startsAt,
      tripBoatId: trips.boatId,
      tripCourseId: trips.courseId,
      diverName: people.fullName,
      diverEmail: bookingAddress,
      shopName: shops.name,
      slug: shops.slug,
      logoUrl: shops.logoUrl,
      timezone: shops.timezone,
      defaultLocale: shops.defaultLocale,
      contactEmail: shops.contactEmail,
      contactPhone: shops.contactPhone,
      reviewUrl: shops.reviewUrl,
      reviewsEnabled: shops.reviewsEnabled,
      buddyLinksEnabled: shops.buddyLinksEnabled,
      sightingsEnabled: shops.sightingsEnabled,
      diverPhotosEnabled: shops.diverPhotosEnabled,
      coursesEnabled: shops.coursesEnabled,
      divePackagesEnabled: shops.divePackagesEnabled,
      tipsEnabled: shops.tipsEnabled,
      currency: shops.currency,
      depthUnit: shops.depthUnit,
      temperatureUnit: shops.temperatureUnit,
      brandColor: shops.brandColor,
      brandDisplayFont: shops.brandDisplayFont,
      courseNextStep: bookings.courseNextStep,
      courseNextStepByPersonId: bookings.courseNextStepByPersonId,
      arrivedAtDesk: deskTrailSaysArrived,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(and(eq(bookings.id, bookingId), liveTrip()))
    .limit(1);
  return row ?? null;
}

type RecapRow = NonNullable<Awaited<ReturnType<typeof readRecapRow>>>;

/**
 * **Why a recap is closed, or null when it is open** — the one gate the page,
 * `/ready` and all four recap writers (photo, tip, review, pulse) ask, so a
 * form loaded before a hold, or a crafted post, never writes through a recap
 * the page would not show (security review of #2123).
 *
 * The order is the disclosure order, and it matters. The booking tier wins
 * first and by name: a cancelled booking and a no-show share `dead`, so the
 * failure state never says which happened — written as a negation, a `no_show`
 * on a called-off departure once took the departure branch and told the two
 * apart (`security-reviewer`, issue #1119). A called-off departure is next,
 * because it is not a fact about the diver. Then the causes that are facts
 * about *this seat*: a held seat (#2082 — whoever holds the link may not be
 * the diver) and a diver the crew left at the dock (#2105) are both `dead`,
 * and are decided **before** the wait, so neither ever reads "your recap isn't
 * ready yet" — a promise that correcting somebody else's roll call would not
 * keep. Only then does a missing diver or crew member hold the whole departure
 * (`waiting`, #2123).
 */
export type RecapClosedReason = "unknown" | "dead" | "departure-cancelled" | "waiting";

export async function recapClosedReason(
  db: AppDb,
  bookingId: string,
  now: Date = nowDate(),
): Promise<RecapClosedReason | null> {
  const row = await readRecapRow(db, bookingId);
  if (!row) return "unknown";
  return recapClosedByRow(row) ?? (await recapClosedBySeat(db, row, bookingId, now));
}

/** The booking tier, then the departure, then the held seat: what the row alone decides. */
function recapClosedByRow(
  row: Pick<RecapRow, "status" | "tripStatus" | "identityUnconfirmedAt">,
): "dead" | "departure-cancelled" | null {
  if (row.status === "cancelled" || row.status === "no_show") return "dead";
  // Read `getRecapPageData`'s doc comment before relaxing this: an active
  // booking on a cancelled trip is the *normal* shape of a blow-out.
  if (row.tripStatus !== "scheduled") return "departure-cancelled";
  if (row.identityUnconfirmedAt) return "dead";
  return null;
}

/** Then the causes the roll call decides: the dock before the wait. */
async function recapClosedBySeat(
  db: AppDb,
  row: Pick<RecapRow, "shopId" | "tripId">,
  bookingId: string,
  now: Date,
  leftAtDock?: Promise<Set<string>>,
): Promise<"dead" | "waiting" | null> {
  const one = [{ booking: { id: bookingId }, shop: { id: row.shopId }, trip: { id: row.tripId } }];
  // Both asked at once, then answered in the disclosure order above: the dock
  // before the wait (code review 2026-10-13, item 29).
  const [leftAtTheDock, waitingOnAMissingPerson] = await Promise.all([
    leftAtDock ?? bookingsLeftAtTheDock(db, one),
    bookingsWaitingOnAMissingPerson(db, one, now),
  ]);
  if (leftAtTheDock.has(bookingId)) return "dead";
  if (waitingOnAMissingPerson.has(bookingId)) return "waiting";
  return null;
}

/** {@link recapClosedReason} as the yes/no a recap writer needs. */
export async function isRecapOpen(
  db: AppDb,
  bookingId: string,
  now: Date = nowDate(),
): Promise<boolean> {
  return (await recapClosedReason(db, bookingId, now)) === null;
}

/**
 * The departure roll call for one booking, corrected for a late boarding: a
 * dock `not_boarded` stands only while no after-dive `boarded` says the diver
 * joined the boat later. The /ready page asks this the same way the recap does.
 */
export async function departureAfterLateBoarding<T extends string | null>(
  db: DbExecutor,
  departure: T,
  candidate: { booking: { id: string }; shop: { id: string }; trip: { id: string } },
): Promise<T | "boarded"> {
  if (departure !== "not_boarded") return departure;
  const leftAtTheDock = await bookingsLeftAtTheDock(db, [candidate]);
  return leftAtTheDock.has(candidate.booking.id) ? departure : "boarded";
}

/**
 * **The bookings the crew left at the dock**, out of a set of candidates: the
 * standing departure result is `not_boarded` and no after-dive `boarded` says
 * the diver sailed after all (a diver who joined the boat at the second site).
 * `/ready` asks the same question through this function, so the readiness link
 * and the recap link never disagree about whether there was a day.
 *
 * At the dock `not_boarded` means "never left" (`src/lib/roll-call.ts`), so
 * there was no day to look back on and the recap would thank them for one
 * (issue #2105). It is read through the manifest's own readers rather than a
 * query of its own, so the standing result agrees with the boat's causal
 * projection: observed corrections and exact-target withdrawals can settle it. A booking on a
 * departure with no roll call at all is never in the set — a shop that does
 * not take one still sends every recap. A booking the crew never counted, on a
 * departure whose roll call was taken, is in it
 * ({@link bookingsNeverCountedAtRollCall}, issue #3822).
 *
 * Grouped by shop because the cron's scan spans every shop, and the readers
 * are tenant-scoped.
 */
export async function bookingsLeftAtTheDock(
  db: DbExecutor,
  candidates: readonly {
    booking: { id: string };
    shop: { id: string };
    trip: { id: string };
  }[],
): Promise<Set<string>> {
  return leftAtTheDockOf(await readDockEvidence(db, candidates));
}

function leftAtTheDockOf(evidence: DockEvidence): Set<string> {
  return new Set([...evidence.notBoarded, ...evidence.neverCounted]);
}

/**
 * **The bookings nobody counted on a departure whose roll call was taken**
 * (issue #3822), out of a set of candidates: the crew stood at the dock and
 * counted (`departureRollCallTakenTripIds`), and this booking has no word at
 * any checkpoint, neither a standing dock result nor an after-dive one. A diver
 * who checked in, was held at the desk and was never tapped is the shape. The
 * crew spoke for everyone else and left this seat unsaid (`sailingUnsaid`), so
 * no clock says they dived: the afterglow and the recap stay shut, as for a
 * diver left at the dock ({@link bookingsLeftAtTheDock}, which includes them).
 * A departure with no roll call at all has no such booking: a shop that does
 * not take one still sends every recap.
 */
export async function bookingsNeverCountedAtRollCall(
  db: DbExecutor,
  candidates: readonly {
    booking: { id: string };
    shop: { id: string };
    trip: { id: string };
  }[],
): Promise<Set<string>> {
  return (await readDockEvidence(db, candidates)).neverCounted;
}

type DockEvidence = { notBoarded: Set<string>; neverCounted: Set<string>; boarded: Set<string> };

/**
 * The dock's evidence for a set of candidates, in the shapes the recap and
 * the afterglow ask for: a standing dock `not_boarded` with no after-dive
 * `boarded` after it, no word at all on a counted departure, and `boarded`:
 * the departure roll call corrected for a late boarding, as
 * {@link departureAfterLateBoarding} answers it for one seat (a dock
 * `boarded`, or a dock `not_boarded` an after-dive `boarded` overrules).
 */
async function readDockEvidence(
  db: DbExecutor,
  candidates: readonly {
    booking: { id: string };
    shop: { id: string };
    trip: { id: string };
  }[],
): Promise<DockEvidence> {
  const bookingsByShop = new Map<string, Map<string, Set<string>>>();
  for (const { shop, trip, booking } of candidates) {
    const byTrip = bookingsByShop.get(shop.id) ?? new Map<string, Set<string>>();
    const ids = byTrip.get(trip.id) ?? new Set<string>();
    ids.add(booking.id);
    byTrip.set(trip.id, ids);
    bookingsByShop.set(shop.id, byTrip);
  }
  const notBoarded = new Set<string>();
  const neverCounted = new Set<string>();
  const boarded = new Set<string>();
  // One shop at a time: the readers may share a transaction's single client.
  for (const [shopId, byTrip] of bookingsByShop) {
    const tripIds = [...byTrip.keys()];
    const [departure, afterDive, taken] = await queryAll(db, [
      () => listDepartureRollCallByTrip(db, shopId, tripIds),
      () => listAfterDiveRollCallByTrip(db, shopId, tripIds),
      () => departureRollCallTakenTripIds(db, shopId, tripIds),
    ]);
    for (const [tripId, states] of departure) {
      const afterDiveHere = afterDive.get(tripId);
      for (const [bookingId, state] of states) {
        // The seat ladder's rule (issue #3823): only an after-dive `boarded`
        // puts a dock `not_boarded` diver on a boat. A "not back aboard"
        // after a dock `not_boarded` contradicts the dock, it does not
        // overrule it (dive-domain review of #2105).
        const countedAboardAfterDive = afterDiveHere?.get(bookingId) === "boarded";
        if (leftAtTheDock({ dockResult: state, countedAboardAfterDive })) notBoarded.add(bookingId);
        else boarded.add(bookingId);
      }
    }
    for (const [tripId, ids] of byTrip) {
      if (!taken.has(tripId)) continue;
      for (const bookingId of ids) {
        if (!departure.get(tripId)?.has(bookingId) && !afterDive.get(tripId)?.has(bookingId)) {
          neverCounted.add(bookingId);
        }
      }
    }
  }
  return { notBoarded, neverCounted, boarded };
}

/**
 * **The bookings whose recap waits because somebody on their departure is "not
 * back aboard"** (issue #2123), out of a set of candidates.
 *
 * A diver counted back after dive one and then marked "not back aboard" after
 * dive two still read as sailed, so four hours after the boat was due home the
 * cron emailed them "welcome back, here's your dive log". If that word is a
 * real incident, the email lands in an inbox a family may be reading. So while
 * any diver or rostered crew member on a departure has an after-dive
 * `not_boarded` standing — the condition Today raises its missing-diver and
 * missing-crew rows on (`tripsWithSomebodyMissing`, src/features/boarding/roll-call-gaps.ts)
 * — **every** recap on that departure waits: the email, a staff send, and the
 * page. That covers the diver themselves, whose last word is the not-back one,
 * and the boatmates, whose "welcome back" would be the same email to a group
 * chat. The manifest's alarm is read, never changed: failing toward "missing"
 * is the safe direction there, and the recap simply follows it.
 *
 * Nothing is recorded as skipped. Once the word is corrected the recap is owed
 * as before: the cron sends it within its lookback, and the link works again.
 */
export async function bookingsWaitingOnAMissingPerson(
  db: AppDb,
  candidates: readonly {
    booking: { id: string };
    shop: { id: string };
    trip: { id: string };
  }[],
  now: Date = nowDate(),
): Promise<Set<string>> {
  const tripIdsByShop = new Map<string, Set<string>>();
  for (const { shop, trip } of candidates) {
    const tripIds = tripIdsByShop.get(shop.id) ?? new Set<string>();
    tripIds.add(trip.id);
    tripIdsByShop.set(shop.id, tripIds);
  }
  const alarmed = new Set<string>();
  // One shop at a time: the reader is tenant-scoped.
  for (const [shopId, tripIds] of tripIdsByShop) {
    for (const tripId of await tripsWithSomebodyMissing(db, shopId, [...tripIds], now)) {
      alarmed.add(tripId);
    }
  }
  return new Set(
    candidates.filter(({ trip }) => alarmed.has(trip.id)).map(({ booking }) => booking.id),
  );
}

/**
 * Everything the recap page renders for one booking, or null when there was no
 * day to look back on. Sites are de-duplicated by name in dive order, so a
 * two-tank day on one site reads as one site, not two.
 *
 * **Three ways there is no day**, and the third was missing until a review
 * caught it (2026-08-28). A **cancelled booking** never held a seat and a
 * **no-show** never boarded; both have been refused here since the surface
 * existed. A **cancelled departure** is the third, and it is the one nothing
 * downstream catches: `callTripBlowout` sets `trips.status = 'cancelled'` and
 * deliberately leaves every booking active, because whether each seat is
 * refunded stays a per-booking staff decision (src/db/blowouts.ts), and
 * `getTripWithBooked` filters `liveTrip()` — the soft-delete predicate — not
 * the status. So on the afternoon a captain called it off, the divers who
 * drove to the dock and were sent home still held an active booking on an
 * ended trip, and this reader handed their page a boat, a crew, a dive count
 * and a tip ask.
 *
 * The recap *email* never had that bug: `sendRecaps` filters
 * `eq(trips.status, "scheduled")`. Folding the surface onto the readiness link
 * removed the only guard, so the guard moves here — one answer to "was there a
 * day" for the send path and both reading paths alike.
 *
 * A fourth arrived with issue #2105: a diver the crew **left at the dock**
 * (`bookingsLeftAtTheDock`), whose booking stays active because they turned up.
 * The send path and this reader ask the same helper.
 */
export async function getRecapPageData(
  db: AppDb,
  bookingId: string,
  checkoutProvider?: CheckoutProvider,
  now: Date = nowDate(),
): Promise<RecapPageData | null> {
  const state = await getRecapPageState(db, bookingId, checkoutProvider, now);
  return state.kind === "recap" ? state.data : null;
}

/**
 * The page's content from {@link readRecapRow}'s row, before the gate has
 * answered (`getRecapPageState` discards it when the recap is closed). The
 * tip comes back as stored; Stripe is asked only once the recap is open.
 */
async function loadRecapPageData(
  db: AppDb,
  row: RecapRow,
  bookingId: string,
  dock: Promise<DockEvidence>,
  now: Date,
): Promise<{
  data: Omit<RecapPageData, "tip">;
  latestTip: Awaited<ReturnType<typeof getLatestTipForBooking>>;
} | null> {
  // One wave: the trip with its booked list beside everything keyed on the
  // row, where the trip used to be read first and the wave waited for it.
  const [
    trip,
    plannedDives,
    boatDives,
    divedRecentlyIds,
    boat,
    crewMap,
    nativeBookings,
    priorVisitRows,
    photos,
    stripeAccount,
    latestTip,
    sessionCertifications,
    nextStepAuthors,
    tappedSightings,
    conservation,
    dockEvidence,
    satOut,
  ] = await Promise.all([
    getTripWithBooked(db, row.shopId, row.tripId),
    listTripDives(db, row.shopId, row.tripId),
    // The only read of `executed_dives` on this page. `listExecutedDives`
    // already drops soft-deleted rows and non-live trips, which is what keeps
    // a deleted dive off a diver's keepsake.
    listExecutedDives(db, row.shopId, row.tripId),
    // Did this diver dive here yesterday? DAN's 18 hours covers multiple days
    // as well as repetitive dives, so the answer widens the fly-safe basis
    // below. One more element of this `Promise.all`, not a second round trip.
    diveDaysBefore(db, row.shopId, [row.personId], row.tripStartsAt, row.timezone),
    row.tripBoatId ? getBoatForHistory(db, row.shopId, row.tripBoatId) : Promise.resolve(null),
    tripCrewByTrip(db, row.shopId, [row.tripId]),
    db
      .select({
        id: bookings.id,
        startsAt: trips.startsAt,
      })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, row.shopId),
          eq(bookings.personId, row.personId),
          // **The one dive-day rule** (`src/db/dive-days.ts`, issue #1694),
          // on diver seats that are not held (`numberedDiveDay`), the days the
          // milestone and "Your days" count too. A blown-out departure is not
          // a dive day unless the crew logged a dive on it (H-20260916-may-diveday-assert-about): a
          // cancellation leaves its bookings active by design, so a plain
          // status read counts days nobody dived, and the imported half of
          // this merge refuses exactly that (`did_not_happen`, below).
          // `visitMilestone` is exact equality on {1, 10, 25, 50, 100}, so a
          // day that moves in or out skips a stamp permanently rather than
          // blurring it: which is why the three readers may never disagree.
          numberedDiveDay(),
          lte(trips.startsAt, row.tripStartsAt),
        ),
      ),
    db
      .select({
        id: priorVisits.id,
        visitedOn: priorVisits.visitedOn,
        statusLabel: priorVisits.statusLabel,
      })
      .from(priorVisits)
      .where(and(eq(priorVisits.shopId, row.shopId), eq(priorVisits.personId, row.personId))),
    listRecapPhotosForBooking(db, row.shopId, bookingId, row.tripId, dock.then(leftAtTheDockOf)),
    getShopStripeAccount(db, row.shopId),
    getLatestTipForBooking(db, row.shopId, bookingId),
    // **The overclaim guard, as a query** (issues #1196, #1205). Three
    // conditions, and a card missing any one of them is not this session's
    // credential: the shop issued it (`issuedByShopAt`), it issued it *from
    // this departure* (`issuedFromTripId`), and it stands as verified. A
    // self-declaration, a pending review, an imported card and a card from
    // another session all read as "nothing was recorded", which is what the
    // recap then says out loud.
    row.tripCourseId
      ? db
          .select({ level: levelCardLevel, issuedAt: cards.issuedByShopAt })
          .from(cards)
          .where(
            and(
              eq(cards.shopId, row.shopId),
              eq(cards.kind, "level"),
              eq(cards.personId, row.personId),
              eq(cards.issuedFromTripId, row.tripId),
              isNotNull(cards.issuedByShopAt),
              eq(cards.status, "verified"),
              isNull(cards.deletedAt),
            ),
          )
          .orderBy(desc(cards.issuedByShopAt))
          .limit(1)
      : Promise.resolve([]),
    // Who wrote the next step, for the name under the words. Read only when
    // there are words: an author with nothing under it renders nothing.
    row.courseNextStep && row.courseNextStepByPersonId
      ? db
          .select({ publicName: people.crewPublicName, consentAt: people.crewPublicConsentAt })
          .from(people)
          // diveday:allow-deleted-people: the name of who wrote the course's next step.
          .where(and(eq(people.id, row.courseNextStepByPersonId), eq(people.shopId, row.shopId)))
          .limit(1)
      : Promise.resolve([]),
    listTripSightings(db, row.shopId, row.tripId),
    tripConservationFacts(db, row.shopId, row.tripId, now),
    dock,
    // The dives the crew said this diver sat out (issue #4307): the record
    // below stops naming their sites. Nothing else on the page reads it; the
    // day, the dive-day count and fly-safe stay the whole boat's.
    satOutDives(db, row.shopId, row.tripId, bookingId),
  ]);
  if (!trip) return null;
  const dives = plannedDives.filter(({ dive }) => !satOut.has(dive.diveNumber));
  const livedDives = boatDives.filter(({ executed }) => !satOut.has(executed.diveNumber));

  const sites: RecapSite[] = [];
  const seen = new Set<string>();
  for (const { diveSite } of dives) {
    if (!diveSite || seen.has(diveSite.name)) continue;
    seen.add(diveSite.name);
    sites.push({ name: diveSite.name });
  }

  // Sites only: this card prints no depth, time or condition of a dive
  // *performed* — those are the diver's to write and a divemaster's to
  // countersign (see `DiveRecord`'s comment). That is also why
  // `executed_dives.not_recorded` needs no handling here; nothing reaches past
  // the site name.
  // One query for the whole day. Grouped per site rather than pooled, because
  // the drawer names the site above each set of faces — which is what keeps the
  // guide a statement about a *place* rather than about this dive (#1192).
  const guides = await listSiteFieldGuides(
    db,
    row.shopId,
    dives.flatMap(({ diveSite }) => (diveSite ? [diveSite.id] : [])),
  );
  const namedSites = new Set<string>();
  const fieldGuide: RecapPageData["fieldGuide"] = [];
  for (const { diveSite } of dives) {
    if (!diveSite || namedSites.has(diveSite.id)) continue;
    namedSites.add(diveSite.id);
    const rows = guides.get(diveSite.id);
    if (!rows?.length) continue;
    fieldGuide.push({
      siteName: diveSite.name,
      rows: rows.map((creature) => ({ id: creature.id, catalogSlug: creature.catalogSlug })),
    });
  }

  // In dive order, first mention wins. A day where both tanks turned up the
  // same turtle says "turtle" once: this is a keepsake line, not a tally.
  //
  // **Two places a crew writes a sighting, one line a diver reads.** The dive
  // log's species are what a divemaster wrote up beside the depth and times; the Seen chips are what the crew tapped at the rail
  // (`trip_sightings`). They are the same claim made on two surfaces, and a
  // diver who was in the water for it should not have their day depend on which
  // one the crew reached for. The log leads because it is per dive and
  // therefore ordered; the taps follow, most-seen first, and a species already
  // named is not repeated.
  //
  // A shop with sightings switched off on Features names none: the line is
  // simply absent, and every sighting stays logged.
  const observedSpecies: string[] = [];
  const logged = row.sightingsEnabled
    ? [...livedDives].sort((a, b) => a.executed.diveNumber - b.executed.diveNumber)
    : [];
  for (const { executed } of logged) {
    const entries = executed.observedSpeciesEntries ?? [];
    const species = entries.length
      ? entries.map((entry) => entry.slug ?? (entry.name ? `custom:${entry.name}` : null))
      : [executed.observedSpeciesSlug];
    for (const item of species)
      if (item && !observedSpecies.includes(item)) observedSpecies.push(item);
  }
  for (const tapped of row.sightingsEnabled ? tappedSightings : []) {
    if (!observedSpecies.includes(tapped.speciesSlug)) observedSpecies.push(tapped.speciesSlug);
  }

  const diveRecord = compareDiveRecord(
    dives.map(({ dive, diveSite }) => ({
      diveNumber: dive.diveNumber,
      siteName: diveSite?.name ?? null,
    })),
    livedDives.map(({ executed, actualSite }) => ({
      diveNumber: executed.diveNumber,
      siteName: actualSite?.name ?? null,
    })),
  );

  // A rider never entered the water and a snorkeler breathes no gas: neither
  // is told when they may fly (issue #2383). Silence, as for a decompression
  // departure.
  const flySafe = isDiver(row.participantType)
    ? flySafeFrom({
        executedDives: boatDives.map(({ executed }) => ({
          diveNumber: executed.diveNumber,
          exitedAt: executed.exitedAt,
        })),
        plannedDives: trip.plannedDives,
        endsAt: trip.endsAt,
        divedRecently: divedRecentlyIds.dived.has(row.personId),
        exceedsNoDecoLimits: trip.exceedsNoDecoLimits,
        decompressionRecently: divedRecentlyIds.decompression.has(row.personId),
        now: nowDate(),
        hours: DEFAULT_FLY_SAFE_HOURS,
      })
    : null;

  // One calendar day is one dive day (glossary **Dive day**): the count every
  // reader says, the milestone and "Your days" included (`diveDayOrdinal`).
  const visitCount = diveDayOrdinal({
    diveDayStarts: nativeBookings.map((booking) => booking.startsAt),
    visits: priorVisitRows,
    timezone: row.timezone,
    throughDay: calendarDateInTimezone(trip.startsAt, row.timezone),
  });
  const crew = (crewMap.get(row.tripId) ?? []).map((c) => c.name);

  const sessionCertification = sessionCertifications[0] ?? null;
  const nextStepWords = row.courseNextStep?.trim() || null;
  // Signed as `/ready` signs it (`courseNextStepForBooking`): the crew public
  // name the instructor consented to show divers, never `full_name`. No
  // consent keeps the words and drops the name.
  const nextStepAuthorRow = nextStepAuthors[0];
  const nextStepAuthor =
    (nextStepAuthorRow?.consentAt && nextStepAuthorRow.publicName?.trim()) || null;

  const data: Omit<RecapPageData, "tip"> = {
    conservation,
    shop: {
      id: row.shopId,
      name: row.shopName,
      slug: row.slug,
      logoUrl: row.logoUrl,
      timezone: row.timezone,
      defaultLocale: row.defaultLocale,
      contactEmail: row.contactEmail,
      contactPhone: row.contactPhone,
      reviewUrl: row.reviewUrl,
      reviewsEnabled: row.reviewsEnabled,
      buddyLinksEnabled: row.buddyLinksEnabled,
      diverPhotosEnabled: row.diverPhotosEnabled,
      coursesEnabled: row.coursesEnabled,
      divePackagesEnabled: row.divePackagesEnabled,
      depthUnit: row.depthUnit,
      temperatureUnit: row.temperatureUnit,
      brandColor: row.brandColor,
      brandDisplayFont: row.brandDisplayFont,
    },
    course: trip.course
      ? {
          title: trip.course.title,
          // An author this shop does not hold gives no note at all, as on
          // `/ready`: the words only stand under one of its own people.
          nextStep:
            nextStepWords && nextStepAuthorRow
              ? { words: nextStepWords, byName: nextStepAuthor }
              : null,
          certification:
            sessionCertification?.issuedAt && sessionCertification.level
              ? { level: sessionCertification.level, issuedAt: sessionCertification.issuedAt }
              : null,
        }
      : null,
    trip: {
      id: row.tripId,
      title: trip.title,
      courseId: trip.courseId,
      lensId: trip.lensId,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      plannedDives: trip.plannedDives,
      waterTemperatureC: trip.waterTemperatureC,
      visibilityMeters: trip.visibilityMeters,
      surfaceConditions: trip.surfaceConditions,
      boatName: boat?.name ?? null,
      crew,
    },
    diverName: row.diverName,
    crewChoices: (crewMap.get(row.tripId) ?? []).map((member) => ({
      choice: crewThanksChoice(row.tripId, member.id),
      name: member.name,
    })),
    sites,
    diveRecord,
    flySafe,
    fieldGuide,
    observedSpecies,
    bookingId,
    personId: row.personId,
    seenThatDay: {
      boardedAtRollCall: dockEvidence.boarded.has(bookingId),
      arrivedAtDesk: row.arrivedAtDesk,
    },
    shoutout: trip.recapShoutout,
    // Recap photos switched off: the diver's page shows no album; every photo
    // is kept, and staff still see each one for takedown.
    photos: row.diverPhotosEnabled ? photos : [],
    // A phone-only diver (a supported case — their recap can go out by SMS
    // instead) has nothing `startTipCheckout` can hand to Stripe as a
    // customer email; offering the form anyway would fail on every
    // submission (Codex finding).
    // And never for a shop that switched tips off (`shops.tips_enabled`).
    canTip: row.tipsEnabled && Boolean(row.diverEmail) && canAcceptPayments(stripeAccount),
    currency: toShopCurrency(row.currency),
    visitCount,
  };
  return { data, latestTip };
}

/**
 * A diver's recap photos, newest first: their own, the crew's departure photos,
 * and the photos other divers on the same departure chose to share with the
 * boat (H-20261014-share-photo-with-boat, ADR 20261016-shared-boat-photos).
 *
 * **A shared photo shows only to the sharer's own boat.** The read is the
 * departure the recap is for, and the sharer's seat must still be one the
 * recap would show (not cancelled, not a no-show), so a seat taken off the
 * boat afterwards takes its shared photos off everyone else's page with it.
 * Erasure deletes the photo row itself (`src/features/records/anonymize.ts`), so an erased
 * diver's name can never reach this read.
 */
async function listRecapPhotosForBooking(
  db: AppDb,
  shopId: string,
  bookingId: string,
  tripId?: string,
  leftAtDock?: Promise<Set<string>>,
): Promise<RecapPhotoView[]> {
  const [diverRows, crewRows] = await Promise.all([
    // The diver's own photos and the boat's shared ones in one read: the
    // other seats' half carries the rules of {@link boatShares}.
    db
      .select({
        id: recapPhotos.id,
        bookingId: recapPhotos.bookingId,
        imageUrl: recapPhotos.imageUrl,
        caption: recapPhotos.caption,
        sharedWithBoatAt: recapPhotos.sharedWithBoatAt,
        createdAt: recapPhotos.createdAt,
        sharerName: people.fullName,
      })
      .from(recapPhotos)
      .innerJoin(
        bookings,
        and(eq(bookings.id, recapPhotos.bookingId), eq(bookings.shopId, recapPhotos.shopId)),
      )
      .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, shopId)))
      .where(
        and(
          eq(recapPhotos.shopId, shopId),
          tripId
            ? or(eq(recapPhotos.bookingId, bookingId), boatShares(tripId, bookingId))
            : eq(recapPhotos.bookingId, bookingId),
        ),
      )
      .orderBy(desc(recapPhotos.createdAt)),
    tripId
      ? db
          .select({
            id: tripRecapPhotos.id,
            imageUrl: tripRecapPhotos.imageUrl,
            createdAt: tripRecapPhotos.createdAt,
          })
          .from(tripRecapPhotos)
          .where(and(eq(tripRecapPhotos.shopId, shopId), eq(tripRecapPhotos.tripId, tripId)))
          .orderBy(desc(tripRecapPhotos.createdAt))
      : Promise.resolve([]),
  ]);
  const own = diverRows.filter((row) => row.bookingId === bookingId);
  const shared = diverRows.filter((row) => row.bookingId !== bookingId);
  // A seat left at the dock is off the boat (ADR 20261016-shared-boat-photos
  // §3), asked only when somebody shared anything at all.
  const ashore =
    shared.length > 0 && tripId
      ? await (leftAtDock ??
          bookingsLeftAtTheDock(
            db,
            [...new Set(shared.map((row) => row.bookingId))].map((id) => ({
              booking: { id },
              shop: { id: shopId },
              trip: { id: tripId },
            })),
          ))
      : new Set<string>();
  return [
    ...own.map(({ id, imageUrl, caption, sharedWithBoatAt, createdAt }) =>
      sharedWithBoatAt
        ? { id, imageUrl, caption, createdAt, sharedWithBoat: true }
        : { id, imageUrl, caption, createdAt },
    ),
    ...crewRows.map((photo) => ({ ...photo, caption: null })),
    ...shared
      .filter((row) => !ashore.has(row.bookingId))
      .map(({ id, imageUrl, caption, createdAt, sharerName }) => ({
        id,
        imageUrl,
        caption,
        createdAt,
        sharedBy: firstNameOf(sharerName, sharerName),
      })),
  ]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map(({ createdAt: _createdAt, ...photo }) => photo);
}

/**
 * The photos other divers on this departure shared with the boat. Never this
 * booking's own (those are the other half of the read above).
 *
 * Only from a seat a recap would show (ADR 20261016-shared-boat-photos §3;
 * security review of layer r5-4, F2): not cancelled or a no-show, not held
 * (its holder may not be the person whose name it would carry), and not a
 * removed or erased diver's; a seat left at the dock is dropped after the read.
 */
function boatShares(tripId: string, bookingId: string): SQL {
  return and(
    eq(recapPhotos.tripId, tripId),
    eq(bookings.tripId, tripId),
    ne(recapPhotos.bookingId, bookingId),
    isNotNull(recapPhotos.sharedWithBoatAt),
    notInArray(bookings.status, ["cancelled", "no_show"]),
    isNull(bookings.identityUnconfirmedAt),
    isNull(people.deletedAt),
    isNull(people.anonymizedAt),
  ) as SQL;
}

export type RecapPhotoEligibility =
  | { ok: true }
  | { ok: false; reason: "not_found" | "cancelled" | "limit" };

/**
 * Whether the shop takes recap photos (`shops.diver_photos_enabled`, the
 * Features switch). Off, every upload door refuses as if there were nothing to
 * add to; photos already added stay, and staff can still take one down.
 */
async function diverPhotosOn(db: DbExecutor, shopId: string): Promise<boolean> {
  const [shop] = await db
    .select({ on: shops.diverPhotosEnabled })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop?.on === true;
}

/**
 * Whether a booking may take another recap photo — the same booking/cancelled/cap
 * gate as `addRecapPhoto`, but read-only. The public upload action runs this
 * *before* writing bytes to blob storage, so a cancelled booking or one already
 * at its cap is rejected without an orphaned upload (a shared recap link is a
 * write capability — this bounds the expensive side effect, not just the row).
 *
 * `no_show` is refused the same way as `cancelled` (Codex finding), reported
 * under the same `"cancelled"` reason rather than a distinguishable one — a
 * no-show never dived either, and `getRecapPageData` already treats the two
 * identically (returns `null` for both) for the same fail-closed-uniformly
 * reason the rest of this token surface follows: a link's failure state must
 * never disclose *why* a booking is unreachable. Matters independently of
 * that page-level gate because a recap link can be bookmarked/reloaded from
 * before a staff correction — a form loaded while the booking still read
 * `booked` could otherwise still write photos into a no-show's gallery after
 * the fact.
 */
export async function canAddRecapPhoto(
  db: AppDb,
  bookingId: string,
): Promise<RecapPhotoEligibility> {
  const [booking] = await db
    .select({ shopId: bookings.shopId, status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, bookingId))
    .limit(1);
  if (!booking) return { ok: false, reason: "not_found" };
  if (!(await diverPhotosOn(db, booking.shopId))) return { ok: false, reason: "not_found" };
  if (booking.status === "cancelled" || booking.status === "no_show") {
    return { ok: false, reason: "cancelled" };
  }
  const [{ count: existing } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(recapPhotos)
    .where(and(eq(recapPhotos.shopId, booking.shopId), eq(recapPhotos.bookingId, bookingId)));
  if (existing >= MAX_RECAP_PHOTOS_PER_BOOKING) return { ok: false, reason: "limit" };
  return { ok: true };
}

export type AddRecapPhotoResult =
  | { ok: true; photo: RecapPhotoView }
  | { ok: false; reason: "not_found" | "cancelled" | "limit" };

/**
 * Attach a photo to a diver's recap. The booking is resolved and shop/trip are
 * derived from it (never trusted from the caller), a cancelled booking is
 * refused, and a booking already at its photo cap is refused rather than
 * silently dropped. The whole check-and-insert runs in one transaction that
 * locks the booking row `FOR UPDATE`, so the cap is enforced atomically: this is
 * a public token-auth endpoint, and without the lock two concurrent uploads on
 * the same booking could both read `count = cap-1` under READ COMMITTED and both
 * insert, blowing past the cap (and its 5 MB-per-blob cost bound). Mirrors the
 * booking-capacity lock in `bookings.ts`; PGlite is single-connection so tests
 * can't exhibit the race — the lock is for production Postgres. The caption is
 * truncated to a server bound. The image URL comes from the storage seam upstream.
 */
export async function addRecapPhoto(
  db: AppDb,
  input: {
    bookingId: string;
    imageUrl: string;
    caption?: string | null;
    /** The sharer's own tick under "Add to my recap" (H-20261014-share-photo-with-boat); off unless given. */
    shareWithBoat?: boolean;
    now?: Date;
  },
): Promise<AddRecapPhotoResult> {
  return db.transaction(async (tx) => {
    const [booking] = await tx
      .select({ shopId: bookings.shopId, tripId: bookings.tripId, status: bookings.status })
      .from(bookings)
      .where(eq(bookings.id, input.bookingId))
      .limit(1)
      .for("update");
    if (!booking) return { ok: false, reason: "not_found" };
    if (!(await diverPhotosOn(tx, booking.shopId))) return { ok: false, reason: "not_found" };
    // Same no_show/cancelled treatment as canAddRecapPhoto above (Codex
    // finding) — the locked, insert-time check, not just the pre-storage one.
    if (booking.status === "cancelled" || booking.status === "no_show") {
      return { ok: false, reason: "cancelled" };
    }

    const [{ count: existing } = { count: 0 }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(recapPhotos)
      .where(
        and(eq(recapPhotos.shopId, booking.shopId), eq(recapPhotos.bookingId, input.bookingId)),
      );
    if (existing >= MAX_RECAP_PHOTOS_PER_BOOKING) return { ok: false, reason: "limit" };

    const caption = input.caption?.trim().slice(0, MAX_RECAP_CAPTION_LENGTH) || null;
    const [photo] = await tx
      .insert(recapPhotos)
      .values({
        shopId: booking.shopId,
        bookingId: input.bookingId,
        tripId: booking.tripId,
        imageUrl: input.imageUrl,
        caption,
        sharedWithBoatAt: input.shareWithBoat ? (input.now ?? nowDate()) : null,
      })
      .returning({
        id: recapPhotos.id,
        imageUrl: recapPhotos.imageUrl,
        caption: recapPhotos.caption,
      });
    if (!photo) return { ok: false, reason: "not_found" };
    return { ok: true, photo };
  });
}

export type StaffRecapPhoto = RecapPhotoView & {
  diverName: string;
  bookingId: string;
  /** The diver shared it with everyone on the boat, so it shows on their recaps too. */
  sharedWithBoat: boolean;
};

/** Every diver photo on these trips, with who shared it — the close-out's moderation gallery. */
export async function listRecapPhotosForTrips(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
): Promise<(StaffRecapPhoto & { tripId: string })[]> {
  if (tripIds.length === 0) return [];
  return db
    .select({
      id: recapPhotos.id,
      imageUrl: recapPhotos.imageUrl,
      caption: recapPhotos.caption,
      diverName: people.fullName,
      bookingId: recapPhotos.bookingId,
      tripId: recapPhotos.tripId,
      sharedWithBoat: sql<boolean>`${recapPhotos.sharedWithBoatAt} is not null`,
    })
    .from(recapPhotos)
    .innerJoin(bookings, eq(bookings.id, recapPhotos.bookingId))
    .innerJoin(people, eq(people.id, bookings.personId))
    .where(and(eq(recapPhotos.shopId, shopId), inArray(recapPhotos.tripId, [...tripIds])))
    .orderBy(desc(recapPhotos.createdAt));
}

export type DeleteRecapPhotoResult =
  | { deleted: true; imageUrl: string; personId: string }
  | { deleted: false };

/**
 * Take a photo down — the moderation seam, shop-scoped. Returns the removed
 * row's URL so the caller can queue the blob object for deletion too
 * (CR-012) — this function only owns the row.
 */
export async function deleteRecapPhoto(
  db: AppDb,
  shopId: string,
  photoId: string,
): Promise<DeleteRecapPhotoResult> {
  const [removed] = await db
    .delete(recapPhotos)
    .where(and(eq(recapPhotos.id, photoId), eq(recapPhotos.shopId, shopId)))
    .returning({ imageUrl: recapPhotos.imageUrl, bookingId: recapPhotos.bookingId });
  if (!removed) return { deleted: false };
  const [booking] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.id, removed.bookingId), eq(bookings.shopId, shopId)));
  if (!booking) throw new Error("recap_photo_subject_missing");
  return { deleted: true, imageUrl: removed.imageUrl, personId: booking.personId };
}

/**
 * **The sharer takes a photo back from the boat** (issue #2806; ADR
 * 20261016-shared-boat-photos, Consequences): clearing `shared_with_boat_at`
 * is the whole act, and the photo stays on the sharer's own recap.
 *
 * Only the booking that uploaded the photo may clear it: the caller passes the
 * booking its own verified token resolved to, never one the form names, and a
 * photo of another seat on the same boat matches no row. A photo already
 * unshared (or never shared) reports `ok: false` and changes nothing.
 */
export async function unshareRecapPhoto(
  db: AppDb,
  input: { bookingId: string; photoId: string },
): Promise<{ ok: boolean }> {
  const [cleared] = await db
    .update(recapPhotos)
    .set({ sharedWithBoatAt: null })
    .where(
      and(
        eq(recapPhotos.id, input.photoId),
        eq(recapPhotos.bookingId, input.bookingId),
        isNotNull(recapPhotos.sharedWithBoatAt),
      ),
    )
    .returning({ id: recapPhotos.id });
  return { ok: Boolean(cleared) };
}

/** Staff photos taken on a departure, newest first. They are shared into each diver recap. */
export type CrewRecapPhoto = { id: string; imageUrl: string };

export type CrewRecapPhotoEligibility =
  | { ok: true }
  | { ok: false; reason: "not_found" | "not_ended" | "not_staff" | "limit" };

async function canStaffUploadCrewRecapPhoto(db: AppDb, shopId: string, personId: string) {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  return Boolean(roles && isStaff(roles));
}

/**
 * The pre-storage gate for a crew image. The upload action uses it before
 * bytes reach Blob storage, and `addCrewRecapPhoto` repeats it under a trip
 * lock to close the concurrent-upload race.
 */
export async function canAddCrewRecapPhoto(
  db: AppDb,
  input: { shopId: string; tripId: string; uploadedByPersonId: string; now?: Date },
): Promise<CrewRecapPhotoEligibility> {
  const now = input.now ?? nowDate();
  if (!(await canStaffUploadCrewRecapPhoto(db, input.shopId, input.uploadedByPersonId))) {
    return { ok: false, reason: "not_staff" };
  }
  if (!(await diverPhotosOn(db, input.shopId))) return { ok: false, reason: "not_found" };
  const [trip] = await db
    .select({ endsAt: trips.endsAt, status: trips.status })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
    .limit(1);
  if (trip?.status !== "scheduled") return { ok: false, reason: "not_found" };
  if (trip.endsAt > now) return { ok: false, reason: "not_ended" };
  const [{ count: existing } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tripRecapPhotos)
    .where(and(eq(tripRecapPhotos.shopId, input.shopId), eq(tripRecapPhotos.tripId, input.tripId)));
  return existing >= MAX_CREW_RECAP_PHOTOS_PER_TRIP ? { ok: false, reason: "limit" } : { ok: true };
}

export type AddCrewRecapPhotoResult =
  | { ok: true; photo: CrewRecapPhoto }
  | { ok: false; reason: "not_found" | "not_ended" | "not_staff" | "limit" };

/**
 * Attach a staff-owned image to one completed departure. The row has no
 * booking by design: one upload is shared into every diver recap for the
 * completed departure.
 */
export async function addCrewRecapPhoto(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    uploadedByPersonId: string;
    imageUrl: string;
    now?: Date;
  },
): Promise<AddCrewRecapPhotoResult> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    const roles = await loadActiveStaffRoles(tx, input.shopId, input.uploadedByPersonId);
    if (!roles || !isStaff(roles)) return { ok: false, reason: "not_staff" } as const;
    if (!(await diverPhotosOn(tx, input.shopId)))
      return { ok: false, reason: "not_found" } as const;
    const [trip] = await tx
      .select({ endsAt: trips.endsAt, status: trips.status })
      .from(trips)
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
      .limit(1)
      .for("update");
    if (trip?.status !== "scheduled") return { ok: false, reason: "not_found" } as const;
    if (trip.endsAt > now) return { ok: false, reason: "not_ended" } as const;
    if (await hasSentTripRecap(tx, input.shopId, input.tripId)) {
      return { ok: false, reason: "not_found" } as const;
    }
    const [{ count: existing } = { count: 0 }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(tripRecapPhotos)
      .where(
        and(eq(tripRecapPhotos.shopId, input.shopId), eq(tripRecapPhotos.tripId, input.tripId)),
      );
    if (existing >= MAX_CREW_RECAP_PHOTOS_PER_TRIP) return { ok: false, reason: "limit" } as const;
    const [photo] = await tx
      .insert(tripRecapPhotos)
      .values({
        shopId: input.shopId,
        tripId: input.tripId,
        imageUrl: input.imageUrl,
        uploadedByPersonId: input.uploadedByPersonId,
      })
      .returning({ id: tripRecapPhotos.id, imageUrl: tripRecapPhotos.imageUrl });
    if (!photo) throw new Error("addCrewRecapPhoto: insert returned no row");
    return { ok: true, photo } as const;
  });
}

/** The crew's own photos on these trips — the close-out's shared recap gallery. */
export async function listCrewRecapPhotosForTrips(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
): Promise<(CrewRecapPhoto & { tripId: string })[]> {
  if (tripIds.length === 0) return [];
  return db
    .select({
      id: tripRecapPhotos.id,
      imageUrl: tripRecapPhotos.imageUrl,
      tripId: tripRecapPhotos.tripId,
    })
    .from(tripRecapPhotos)
    .where(and(eq(tripRecapPhotos.shopId, shopId), inArray(tripRecapPhotos.tripId, [...tripIds])))
    .orderBy(desc(tripRecapPhotos.createdAt));
}

export type DeleteCrewRecapPhotoResult = { deleted: true; imageUrl: string } | { deleted: false };

/** A successful delivery freezes the close-out's shared recap content. */
export async function hasSentTripRecap(db: DbExecutor, shopId: string, tripId: string) {
  const rows = await db
    .select({
      bookingId: bookings.id,
      bookingStatus: bookings.status,
      deliveryStatus: notificationDeliveries.status,
    })
    .from(bookings)
    .leftJoin(
      notificationDeliveries,
      and(
        eq(notificationDeliveries.bookingId, bookings.id),
        eq(notificationDeliveries.shopId, shopId),
        eq(notificationDeliveries.kind, "trip_recap"),
      ),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatNotCancelled,
        ne(bookings.status, "no_show"),
        // Never sent one while held (#2082), so not owed one either.
        isNull(bookings.identityUnconfirmedAt),
      ),
    );
  // A diver left at the dock is never sent one, so counting them would hold
  // the departure at "not sent" forever.
  const ashore = await bookingsLeftAtTheDock(
    db,
    rows.map((row) => ({
      booking: { id: row.bookingId },
      shop: { id: shopId },
      trip: { id: tripId },
    })),
  );
  const owed = rows.filter((row) => !ashore.has(row.bookingId));
  return owed.length > 0 && owed.every((row) => row.deliveryStatus === "sent");
}

/** Set (or clear, with an empty string) a trip's crew-authored recap shout-out. */
export async function setTripRecapShoutout(
  db: AppDb,
  shopId: string,
  tripId: string,
  shoutout: string,
): Promise<boolean> {
  if (await hasSentTripRecap(db, shopId, tripId)) return false;
  const [trip] = await db
    .update(trips)
    .set({ recapShoutout: shoutout.trim() || null })
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .returning({ id: trips.id });
  return Boolean(trip);
}

/** Delete a shared close-out image and return its URL for tracked Blob cleanup. */
export async function deleteCrewRecapPhoto(
  db: AppDb,
  shopId: string,
  photoId: string,
): Promise<DeleteCrewRecapPhotoResult> {
  const [removed] = await db
    .delete(tripRecapPhotos)
    .where(and(eq(tripRecapPhotos.id, photoId), eq(tripRecapPhotos.shopId, shopId)))
    .returning({ imageUrl: tripRecapPhotos.imageUrl });
  return removed ? { deleted: true, imageUrl: removed.imageUrl } : { deleted: false };
}

/**
 * How far back a run looks for departed trips. The hourly recap scan catches a
 * trip on its first run after the four-hour floor; 48h leaves a full missed-run
 * of slack, and the once-per-booking `trip_recap` delivery row means an
 * overlapping window never double-sends (docs ADR 20260721-scheduled-reminder-cadence).
 */
export const RECAP_LOOKBACK_HOURS = 48;

export type RecapRunSummary = {
  /** Active bookings on trips that departed inside the lookback window. */
  scanned: number;
  /** Recaps whose tracked channel reported a real send. */
  sent: number;
  /** Bookings whose recap was already delivered. */
  skipped: number;
  /**
   * Recaps that were due and were held for the shop's civil hours
   * (`src/lib/send-window.ts`) — a four-hour delay after a night dive lands at
   * 3 AM. Counted apart from `skipped`: that one means "nothing to send", this
   * one means "something, waiting for morning".
   */
  held: number;
  /** Recaps whose tracked channel failed or was not configured. */
  failed: number;
  /** Divers who self-served out of courtesy email (`people.courtesyEmailOptOutAt`). */
  optedOut: number;
};

export type SendDueRecapsOptions = {
  /** The species names for the highlight line, worded by the caller (`marineLifeNamesIn` in `src/i18n`). */
  marineLifeNamesIn: MarineLifeNamesIn;
  now?: Date;
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  /**
   * Per-shop WhatsApp senders, keyed by shop id; defaults to whatever the
   * scanned shops have connected (docs ADR 20260802-whatsapp-cloud-api-per-shop).
   */
  whatsAppProviders?: Map<string, CourtesyProvider>;
  /** Origin for the recap link; defaults to the configured public app URL. */
  appOrigin?: string | null;
};

type RecapScanScope = { shopId?: string; tripId?: string };

/**
 * Pause automatic recap sending for a trip.
 */
export async function pauseTripRecapAutoSend(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<boolean> {
  const result = await db
    .update(trips)
    .set({ recapAutoSendPaused: true })
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)));
  return (result.rowCount ?? 0) > 0;
}

/**
 * Unpause automatic recap sending for a trip.
 * Sets the new auto-send time to the later of (the original sending time, 1 hour after the unpause).
 */
export async function unpauseTripRecapAutoSend(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  unpausedAt: Date = nowDate(),
): Promise<{ ok: boolean; autoSendAt: Date | null }> {
  const [trip] = await db
    .select({ id: trips.id, endsAt: trips.endsAt, status: trips.status })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip()))
    .limit(1);

  if (trip?.status !== "scheduled") {
    return { ok: false, autoSendAt: null };
  }

  const nextAutoSendAt = unpauseRecapAutoSendAt(trip.endsAt, unpausedAt);
  await db
    .update(trips)
    .set({ recapAutoSendPaused: false, recapAutoSendAt: nextAutoSendAt })
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)));

  return { ok: true, autoSendAt: nextAutoSendAt };
}

/**
 * A staff-triggered send can be initiated whenever staff wants on an ended departure.
 * Sending recaps creates delivery records, naturally stopping any future automatic send.
 */
export type SendTripRecapsResult =
  | { ok: true; summary: RecapRunSummary }
  | { ok: false; reason: "not_found" }
  /** Somebody on the departure is "not back aboard" (#2123): nothing was sent. */
  | { ok: false; reason: "held" };

export async function sendTripRecaps(
  db: AppDb,
  input: { shopId: string; tripId: string; options: SendDueRecapsOptions },
): Promise<SendTripRecapsResult> {
  const now = input.options.now ?? nowDate();
  const [trip] = await db
    .select({ id: trips.id, endsAt: trips.endsAt, status: trips.status })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
    .limit(1);
  if (trip?.status !== "scheduled") return { ok: false, reason: "not_found" };
  if ((await tripsWithSomebodyMissing(db, input.shopId, [input.tripId], now)).size > 0) {
    return { ok: false, reason: "held" };
  }
  return {
    ok: true,
    summary: await sendRecaps(
      db,
      { ...input.options, now },
      { shopId: input.shopId, tripId: input.tripId },
    ),
  };
}

/**
 * Send the post-trip recap for every booking on a trip that departed within the
 * lookback window and hasn't been sent one yet. Idempotent by the same
 * one-row-per-(booking, kind) delivery dedup as the pre-trip reminders. The
 * recap link is the whole point, so a run with no resolvable app origin records
 * `not_configured` (surfaced on the staff dashboard) rather than sending a
 * dead-end email. Email is the tracked channel; a textable phone gets a
 * courtesy text on top — over the shop's own WhatsApp when it has connected
 * one, over platform SMS otherwise (`src/lib/notifications/courtesy.ts`).
 */
export async function sendDueRecaps(
  db: AppDb,
  options: SendDueRecapsOptions,
): Promise<RecapRunSummary> {
  return sendRecaps(db, options);
}

/** Shared dispatcher for the all-shop cron and a single eligible departure. */
async function sendRecaps(
  db: AppDb,
  options: SendDueRecapsOptions,
  scope: RecapScanScope = {},
): Promise<RecapRunSummary> {
  const now = options.now ?? nowDate();
  const emailProvider = notificationProviderForDb(options.emailProvider);
  const smsProvider = stopListedSmsProvider(
    db,
    options.smsProvider ?? smsProviderFromEnvironment(),
  );
  const origin = options.appOrigin === undefined ? publicAppUrl() : options.appOrigin;
  const since = new Date(now.getTime() - RECAP_LOOKBACK_HOURS * HOUR_MS);
  const eligibleBefore = new Date(now.getTime() - rungOffsetMs("recap_due"));

  const candidates = await db
    .select({ booking: bookings, person: bookingRecipient, trip: trips, shop: shops })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        seatNotCancelled,
        // A no-show never dived — sending "here's what you dived" (and the
        // tip/review asks that ride the same page) would be dishonest
        // (Codex finding).
        ne(bookings.status, "no_show"),
        // A held seat waits for staff to confirm who took it (#2082): the
        // recap is about the matched diver record, sent to its address.
        isNull(bookings.identityUnconfirmedAt),
        eq(trips.status, "scheduled"),
        // A rehearsal's test divers get no recap, by any channel (ADR
        // 20261012-rehearsal-departures).
        notRehearsal(),
        ...(scope.shopId ? [eq(trips.shopId, scope.shopId)] : []),
        ...(scope.tripId
          ? [eq(trips.id, scope.tripId)]
          : [
              eq(trips.recapAutoSendPaused, false),
              isNotNull(trips.endsAt),
              // A recap a staffer released late (`unpauseTripRecapAutoSend`) —
              // a hold on a missing diver can outlast the lookback (#2123) —
              // is in the window by its rescheduled time, not lost to it.
              or(gt(trips.endsAt, since), gt(trips.recapAutoSendAt, since)),
              or(
                and(isNotNull(trips.recapAutoSendAt), lte(trips.recapAutoSendAt, now)),
                and(isNull(trips.recapAutoSendAt), lte(trips.endsAt, eligibleBefore)),
              ),
            ]),
      ),
    );
  // A diver the crew left at the dock never dived, for the same reason a
  // no-show never did — but nobody marks a no-show for someone who turned up,
  // so the roll call is the only place that fact is written (issue #2105).
  const ashore = await bookingsLeftAtTheDock(db, candidates);
  // And nobody on a boat with somebody "not back aboard" is told "welcome
  // back" (issue #2123). Not recorded as skipped: the recap is still owed.
  const waiting = await bookingsWaitingOnAMissingPerson(db, candidates, now);
  const rows = candidates.filter(
    (row) => !ashore.has(row.booking.id) && !waiting.has(row.booking.id),
  );
  const summary: RecapRunSummary = {
    scanned: rows.length,
    sent: 0,
    skipped: 0,
    held: 0,
    failed: 0,
    optedOut: 0,
  };
  if (rows.length === 0) return summary;

  // One query for the whole scan rather than a lookup per booking.
  const whatsAppProviders =
    options.whatsAppProviders ??
    (await whatsAppProvidersForShops(
      db,
      rows.map((row) => row.shop.id),
    ));

  const bookingIds = rows.map((r) => r.booking.id);
  const delivered = await db
    .select({ bookingId: notificationDeliveries.bookingId })
    .from(notificationDeliveries)
    .where(
      and(
        inArray(notificationDeliveries.bookingId, bookingIds),
        eq(notificationDeliveries.kind, "trip_recap"),
        eq(notificationDeliveries.status, "sent"),
      ),
    );
  const alreadySent = new Set(delivered.map((d) => d.bookingId));

  // Group unsent, send-window-eligible work once. Delivered and held rows
  // still reach the outcome loop below, preserving scanned/skipped/held counts.
  const pendingByTrip = new Map<string, typeof rows>();
  for (const row of rows) {
    if (alreadySent.has(row.booking.id) || !shopClock(row.shop, now).maySend("trip_recap"))
      continue;
    const group = pendingByTrip.get(row.trip.id);
    if (group) group.push(row);
    else pendingByTrip.set(row.trip.id, [row]);
  }

  // **The highlight a crew left blank**, for a shop that switched on "Recap
  // highlights": Claude's line from the logged sightings, written to the trip
  // before the first recap of it goes, so every diver on the boat and the page
  // read the same words. Never over a crew's own; dark or refused, the recap
  // goes without one exactly as before (`src/features/after-the-dive/recap/recap-assist.store.ts`).
  for (const [first] of pendingByTrip.values()) {
    const { trip, shop } = first;
    await autoFillRecapLine(db, trip, shop, options.marineLifeNamesIn);
  }

  // When each diver may fly (`src/lib/fly-safe.ts`), from the same
  // `executed_dives` the after-state reads.
  //
  // **Keyed by booking, not by trip.** The reads are still once per departure
  // — the dive record and the who-dived-yesterday set are both fetched inside
  // this loop — but the *answer* is per diver, because "dived on an earlier
  // day" is a fact about a person (issue #1439). Two divers on one boat may
  // honestly read 18 and 24. The invariant that survives, and the one the
  // regression test pins, is that this email and `getRecapPageData` never
  // disagree about **one diver** — not that a boat agrees with itself.
  const flySafeByBooking = new Map<string, FlySafeResult | null>();
  await queryBatches(
    db,
    [...pendingByTrip.values()].map((tripRows) => async () => {
      const first = tripRows[0];
      const tripId = first.trip.id;
      const shopId = first.shop.id;
      const [lived, divedRecentlyIds] = await queryAll(db, [
        () => listExecutedDives(db, shopId, tripId),
        () =>
          diveDaysBefore(
            db,
            shopId,
            tripRows.map((r) => r.booking.personId),
            first.trip.startsAt,
            first.shop.timezone,
          ),
      ]);
      const executed = lived.map(({ executed: dive }) => ({
        diveNumber: dive.diveNumber,
        exitedAt: dive.exitedAt,
      }));
      for (const r of tripRows) {
        flySafeByBooking.set(
          r.booking.id,
          // Same silence as the page for a rider or a snorkeler (issue #2383).
          isDiver(r.booking.participantType)
            ? flySafeFrom({
                executedDives: executed,
                plannedDives: first.trip.plannedDives,
                endsAt: first.trip.endsAt,
                divedRecently: divedRecentlyIds.dived.has(r.booking.personId),
                exceedsNoDecoLimits: first.trip.exceedsNoDecoLimits,
                decompressionRecently: divedRecentlyIds.decompression.has(r.booking.personId),
                now,
                hours: DEFAULT_FLY_SAFE_HOURS,
              })
            : null,
        );
      }
    }),
  );

  const emailWork: Array<{
    bookingId: string;
    shopId: string;
    shopName: string;
    phone: string | null;
    smsBody: string;
    locale: string;
    notification: Notification;
  }> = [];
  const smsWork: Array<{
    /** The email was refused for good and this text stands in for it. */
    standsInForEmail?: boolean;
    bookingId: string;
    shopId: string;
    shopName: string;
    phone: string;
    smsBody: string;
    locale: string;
  }> = [];

  for (const { booking, person, trip, shop } of rows) {
    if (alreadySent.has(booking.id)) {
      summary.skipped += 1;
      continue;
    }
    // **A recap four hours after a night dive lands at 3 AM, in every zone.**
    // The demo shop's own board carries a 7:30–11:00 PM night dive, so this is
    // not an edge case a market avoids — it is any shop that dives after dark
    // (issue #697). Held rather than dropped, and safely so: a recap is due
    // from `endsAt + 4h` onwards with no upper bound, so the condition simply
    // stays true until this hourly pass next runs inside the shop's own hours.
    if (!shopClock(shop, now).maySend("trip_recap")) {
      summary.held += 1;
      continue;
    }

    const recapUrl = origin
      ? new URL(recapLinkPath(booking.id, booking.recapLinkEpoch), `${origin}/`).toString()
      : null;
    const phone = smsRecipient(person.phone);
    // No request to negotiate Accept-Language from at a cron fire — but this
    // diver may have told us first-hand on a request of their own, and that
    // outranks the shop's default (docs ADR
    // 20260731-per-person-notification-locale). Null falls back to the shop
    // locale, exactly as before the column existed.
    const locale = recipientLocale(person.locale, shop.defaultLocale);
    const smsBody = recapUrl ? recapText(locale, { shopName: shop.name, recapUrl }) : "";

    if (recapUrl && person.email && !person.courtesyEmailOptOutAt) {
      const unsubscribeToken = await issuePersonCourtesyEmailUnsubscribeToken(db, {
        shopId: shop.id,
        personId: person.id,
      });
      emailWork.push({
        bookingId: booking.id,
        shopId: shop.id,
        shopName: shop.name,
        phone,
        smsBody,
        locale,
        notification: {
          kind: "trip_recap",
          bookingId: booking.id,
          shopId: shop.id,
          to: person.email,
          locale,
          shopName: shop.name,
          tripTitle: trip.title,
          startsAt: trip.startsAt,
          timezone: shop.timezone,
          flySafe: flySafeByBooking.get(booking.id) ?? undefined,
          recapUrl,
          unsubscribeUrl: new URL(`/unsubscribe/${unsubscribeToken}`, `${origin}/`).toString(),
        },
      });
    } else if (recapUrl && phone) {
      smsWork.push({
        bookingId: booking.id,
        shopId: shop.id,
        shopName: shop.name,
        phone,
        smsBody,
        locale,
      });
    } else if (recapUrl && person.email && person.courtesyEmailOptOutAt) {
      // Opted out of courtesy email and no phone to fall back to — not a
      // delivery problem, so no `not_configured` row; just don't send.
      summary.optedOut += 1;
    } else {
      // No app origin (no link to send) or no reachable channel — record the gap.
      await recordNotificationDelivery(db, {
        shopId: shop.id,
        bookingId: booking.id,
        kind: "trip_recap",
        delivery: { status: "not_configured" },
      });
      summary.failed += 1;
    }
  }

  const emailDeliveries = await sendNotificationBatch(
    db,
    emailWork.map((work) => work.notification),
    emailProvider,
  );
  for (let index = 0; index < emailWork.length; index += 1) {
    const work = emailWork[index];
    const delivery = emailDeliveries[index] ?? { status: "failed" as const, retryable: true };
    await recordNotificationDelivery(db, {
      shopId: work.shopId,
      bookingId: work.bookingId,
      kind: "trip_recap",
      delivery,
    });
    // A dead address does not silence the phone (notifications-03): the text
    // stands in, and its `sent` row is what stops the next pass.
    if (delivery.status === "failed" && !delivery.retryable && work.phone) {
      smsWork.push({ ...work, phone: work.phone, standsInForEmail: true });
      continue;
    }
    // The courtesy text beside a sent email is a row of its own, on its own
    // channel (notifications-14); texts switched off write nothing.
    if (delivery.status === "sent" && work.phone) {
      const courtesy = await sendCourtesyMessage(
        {
          to: work.phone,
          body: work.smsBody,
          locale: work.locale,
          shopName: work.shopName,
        },
        { sms: smsProvider, whatsapp: whatsAppProviders.get(work.shopId) ?? null },
      );
      if (courtesy.delivery.status !== "not_configured")
        await recordNotificationDelivery(db, {
          shopId: work.shopId,
          bookingId: work.bookingId,
          kind: "trip_recap",
          channel: courtesy.channel,
          delivery: courtesy.delivery,
        });
    }
    if (delivery.status === "sent") summary.sent += 1;
    else summary.failed += 1;
  }

  for (const work of smsWork) {
    // Phone-only diver: the courtesy text is the tracked channel, whichever of
    // WhatsApp or SMS carried it.
    const { delivery, channel } = await sendCourtesyMessage(
      {
        to: work.phone,
        body: work.smsBody,
        locale: work.locale,
        shopName: work.shopName,
      },
      { sms: smsProvider, whatsapp: whatsAppProviders.get(work.shopId) ?? null },
    );
    // A stand-in that could not go leaves the email's refused row as the record.
    if (work.standsInForEmail && delivery.status === "not_configured") {
      summary.failed += 1;
      continue;
    }
    await recordNotificationDelivery(db, {
      shopId: work.shopId,
      bookingId: work.bookingId,
      kind: "trip_recap",
      channel,
      delivery,
    });
    if (delivery.status === "sent") summary.sent += 1;
    else summary.failed += 1;
  }

  return summary;
}

/** A rejected upload has no record to recover; keep its permanent cleanup attributable and retryable. */
export async function retireRejectedRecapPhoto(
  db: AppDb,
  bookingId: string,
  url: string,
): Promise<void> {
  const [booking] = await db
    .select({ shopId: bookings.shopId, personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  if (!booking) throw new Error("recap_photo_subject_missing");
  await queueAndAttemptMediaDeletion(db, {
    shopId: booking.shopId,
    personId: booking.personId,
    kind: "recap_photo",
    url,
    purgeVersions: true,
  });
}
