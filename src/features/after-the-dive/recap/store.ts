import { and, desc, eq, isNotNull, isNull, lte } from "drizzle-orm";
import { diveDaysBefore, listExecutedDives } from "@/db/after-the-dive/executed-dives";
import { deskTrailSaysArrived } from "@/db/boarding/arrival-provenance";
import {
  departureRollCallTakenTripIds,
  listAfterDiveRollCallByTrip,
  listDepartureRollCallByTrip,
} from "@/db/boarding/manifests";
import { bookingAddress } from "@/db/bookings/booking-address";
import { levelCardLevel } from "@/db/certifications/card-columns";
import type { AppDb, DbExecutor } from "@/db/client";
import { refreshCheckoutFromStripe } from "@/db/money/checkouts";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { getLatestTipForBooking } from "@/db/money/tips";
import { queryAll } from "@/db/platform/query-helpers";
import {
  bookings,
  cards,
  includingRemoved,
  peopleWithRemoved,
  priorVisits,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { listSiteFieldGuides } from "@/db/sites/dive-sites";
import { numberedDiveDay } from "@/db/trips/dive-days";
import { getTripWithBooked, listTripDives, tripCrewByTrip } from "@/db/trips/trips";
import { crewThanksChoice } from "@/features/after-the-dive/crew-thanks-choice";
import { satOutDives } from "@/features/after-the-dive/dive-participation";
import { compareDiveRecord } from "@/features/after-the-dive/dive-record";
import { tripsWithSomebodyMissing } from "@/features/boarding/roll-call-gaps";
import { leftAtTheDock } from "@/features/bookings/seat-ladder";
import { getBoatForHistory } from "@/features/crew-and-boats/boats";
import { tripConservationFacts } from "@/features/sites/conservation";
import { listTripSightings } from "@/features/sites/trip-sightings";
import { isDiver } from "@/lib/bookings/participant-types";
import { toShopCurrency } from "@/lib/money/money";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { diveDayOrdinal } from "@/lib/people/prior-visits";
import { DEFAULT_FLY_SAFE_HOURS, flySafeFrom } from "@/lib/safety/fly-safe";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { listRecapPhotosForBooking } from "./recap-photos.store";
import type { DeadRecapShop, RecapPageData, RecapSite } from "./recap-types";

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
  sharedDock?: Promise<DockEvidence>,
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
  // 2026-10-13b). Every one of them is a read and none is shown until
  // the gate below has said the recap is open, so a closed recap costs the
  // reads and discloses nothing; an open one, the common shape, no longer
  // waits for the gate first. Stripe is the exception and waits: it is asked
  // only for an open recap's pending tip.
  // The dock reader returns the whole departure, not just this booking. Share
  // that same read with the gallery's check of other divers' shared photos.
  // The same read answers whether the roll call put this diver aboard, for
  // the logbook sheet's signature line.
  // `/ready` hands in the read it already made for the afterglow's question.
  const dock =
    sharedDock ??
    readDockEvidence(db, [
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
 * its shop. the `trips` view here is what makes a deleted departure `unknown`.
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
      diverName: peopleWithRemoved.fullName,
      diverEmail: bookingAddress(peopleWithRemoved),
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
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(eq(bookings.id, bookingId))
    .limit(1);
  return row ?? null;
}

type RecapRow = NonNullable<Awaited<ReturnType<typeof readRecapRow>>>;

/**
 * **Why a recap is closed, or null when it is open** — the one gate the page,
 * `/ready` and all four recap writers (photo, tip, review, pulse) ask, so a
 * form loaded before a hold, or a crafted post, never writes through a recap
 * the page would not show.
 *
 * The order is the disclosure order, and it matters. The booking tier wins
 * first and by name: a cancelled booking and a no-show share `dead`, so the
 * failure state never says which happened — written as a negation, a `no_show`
 * on a called-off departure once took the departure branch and told the two
 * apart. A called-off departure is next,
 * because it is not a fact about the diver. Then the causes that are facts
 * about *this seat*: a held seat (whoever holds the link may not be
 * the diver) and a diver the crew left at the dock are both `dead`,
 * and are decided **before** the wait, so neither ever reads "your recap isn't
 * ready yet" — a promise that correcting somebody else's roll call would not
 * keep. Only then does a missing diver or crew member hold the whole departure
 * (`waiting`).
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
  // before the wait.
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
 * **The bookings the crew left at the dock**, out of a set of candidates: the
 * standing departure result is `not_boarded` and no after-dive `boarded` says
 * the diver sailed after all (a diver who joined the boat at the second site).
 * `/ready` asks the same question through this function, so the readiness link
 * and the recap link never disagree about whether there was a day.
 *
 * At the dock `not_boarded` means "never left" (`src/lib/boarding/roll-call.ts`), so
 * there was no day to look back on and the recap would thank them for one.
 * It is read through the manifest's own readers rather than a
 * query of its own, so the standing result agrees with the boat's causal
 * projection: observed corrections and exact-target withdrawals can settle it. A booking on a
 * departure with no roll call at all is never in the set — a shop that does
 * not take one still sends every recap. A booking the crew never counted, on a
 * departure whose roll call was taken, is in it
 * ({@link dockWordForSeat}).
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
 * **What the dock said about one seat**, read off {@link readDockEvidence}: the
 * departure roll call corrected for a late boarding (a dock `not_boarded`
 * stands only while no after-dive `boarded` says the diver joined later), and
 * whether the crew counted this departure and never this seat.
 * `/ready` asks this the same way the recap does, from the same read, so the
 * two links never disagree about whether there was a day. A departure with no
 * roll call at all answers null and not uncounted: a shop that does not take
 * one still sends every recap.
 */
export function dockWordForSeat(
  evidence: DockEvidence,
  bookingId: string,
): { departure: "boarded" | "not_boarded" | null; uncounted: boolean } {
  const departure = evidence.notBoarded.has(bookingId)
    ? "not_boarded"
    : evidence.boarded.has(bookingId)
      ? "boarded"
      : null;
  return { departure, uncounted: evidence.neverCounted.has(bookingId) };
}

export type DockEvidence = {
  notBoarded: Set<string>;
  neverCounted: Set<string>;
  boarded: Set<string>;
};

/**
 * The dock's evidence for a set of candidates, in the shapes the recap and
 * the afterglow ask for: a standing dock `not_boarded` with no after-dive
 * `boarded` after it, no word at all on a counted departure, and `boarded`:
 * the departure roll call corrected for a late boarding, as
 * {@link dockWordForSeat} answers it for one seat (a dock
 * `boarded`, or a dock `not_boarded` an after-dive `boarded` overrules).
 */
export async function readDockEvidence(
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
        // The seat ladder's rule: only an after-dive `boarded`
        // puts a dock `not_boarded` diver on a boat. A "not back aboard"
        // after a dock `not_boarded` contradicts the dock, it does not
        // overrule it.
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
 * back aboard"**, out of a set of candidates.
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
 * caught it. A **cancelled booking** never held a seat and a
 * **no-show** never boarded; both have been refused here since the surface
 * existed. A **cancelled departure** is the third, and it is the one nothing
 * downstream catches: `callTripBlowout` sets `trips.status = 'cancelled'` and
 * deliberately leaves every booking active, because whether each seat is
 * refunded stays a per-booking staff decision (src/db/trips/blowouts/), and
 * `getTripWithBooked` filters the `trips` view — the soft-delete predicate — not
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
 * A fourth: a diver the crew **left at the dock**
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
        startsAt: tripsWithDeleted.startsAt,
      })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, row.shopId),
          eq(bookings.personId, row.personId),
          // **The one dive-day rule** (`src/db/trips/dive-days.ts`),
          // on diver seats that are not held (`numberedDiveDay`), the days the
          // milestone and "Your days" count too. A blown-out departure is not
          // a dive day unless the crew logged a dive on it (H-20260916-may-diveday-assert-about): a
          // cancellation leaves its bookings active by design, so a plain
          // status read counts days nobody dived, and the imported half of
          // this merge refuses exactly that (`did_not_happen`, below).
          // `visitMilestone` is exact equality on {1, 10, 25, 50, 100}, so a
          // day that moves in or out skips a stamp permanently rather than
          // blurring it: which is why the three readers may never disagree.
          numberedDiveDay(tripsWithDeleted),
          lte(tripsWithDeleted.startsAt, row.tripStartsAt),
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
    // **The overclaim guard, as a query**. Three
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
          // biome-ignore lint/plugin/timeIdOrder: picks the newest card; nobody is shown a list.
          .orderBy(desc(cards.issuedByShopAt), desc(cards.id))
          .limit(1)
      : Promise.resolve([]),
    // Who wrote the next step, for the name under the words. Read only when
    // there are words: an author with nothing under it renders nothing.
    row.courseNextStep && row.courseNextStepByPersonId
      ? db
          .select({
            publicName: peopleWithRemoved.crewPublicName,
            consentAt: peopleWithRemoved.crewPublicConsentAt,
          })
          .from(includingRemoved(peopleWithRemoved))
          .where(
            and(
              eq(peopleWithRemoved.id, row.courseNextStepByPersonId),
              eq(peopleWithRemoved.shopId, row.shopId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    listTripSightings(db, row.shopId, row.tripId),
    tripConservationFacts(db, row.shopId, row.tripId, now),
    dock,
    // The dives the crew said this diver sat out: the record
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
  // guide a statement about a *place* rather than about this dive.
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
  // is told when they may fly. Silence, as for a decompression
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
