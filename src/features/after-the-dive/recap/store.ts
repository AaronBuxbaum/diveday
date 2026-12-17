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
import { queryAll, unshownOrder } from "@/db/platform/query-helpers";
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
  | { kind: "recap"; data: RecapPageData }
  /** A blow-out: `callTripBlowout` cancels the trip and leaves every booking active. */
  | { kind: "departure-cancelled"; shop: DeadRecapShop }
  /** Dead, but ours: the booking tier — name the shop, offer its hand. */
  | { kind: "dead"; shop: DeadRecapShop }
  /** Somebody on this departure is "not back aboard": says only that the recap is not ready, never why. */
  | { kind: "waiting"; shop: DeadRecapShop }
  /** The token parsed and resolved no booking at all: name nobody. */
  | { kind: "unknown" };

/**
 * Only a verified signature reaches here, so a closed recap may name the shop (ADR 20260827-first-light).
 * A cancelled booking and a no-show share one sentence; a cancelled departure is not about the diver.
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
  // The page's reads go out beside the gate and none is shown until it opens; Stripe alone waits.
  // The dock read covers the whole departure and is shared with the gallery and the logbook line.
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
  // A pending tip's local status is a lead, not proof: only Stripe confirms it.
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

/** The one row the gate and the page start from; the `trips` view makes a deleted departure `unknown`. */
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
 * The one gate the page, `/ready` and all four recap writers ask. The order is the disclosure order:
 * the booking tier, then the departure, then this seat's causes (held, left at the dock), and only
 * then a missing person holding the whole departure, so no seat reads a "not ready yet" it won't keep.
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
 * A standing dock `not_boarded` with no after-dive `boarded`, or a seat never counted on a departure
 * whose roll call was taken, read through the manifest's own readers. `/ready` asks this too, so the two links never disagree about whether there was a day.
 * A departure with no roll call at all is never in the set.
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

/** A departure with no roll call at all answers null and not uncounted. */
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
        // Only an after-dive `boarded` puts a dock `not_boarded` diver on a boat.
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
 * While anyone on a departure has an after-dive `not_boarded` standing (`tripsWithSomebodyMissing`),
 * every recap on it waits: a real incident's "welcome back" could reach a family's inbox. Nothing
 * is recorded as skipped, so a corrected word lets the recap go as before.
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
 * Null when there was no day: a cancelled booking, a no-show, a cancelled departure (whose bookings
 * stay active), or a diver left at the dock. Sites are de-duplicated by name in dive order.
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

/** Read before the gate answers and discarded when closed; Stripe is asked only once open. */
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
    // `listExecutedDives` drops soft-deleted rows and non-live trips.
    listExecutedDives(db, row.shopId, row.tripId),
    // DAN's 18 hours covers multiple days, so yesterday's dive widens the fly-safe basis.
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
          // The one dive-day rule (H-20260916-may-diveday-assert-about). `visitMilestone` is exact
          // equality, so readers that disagree would skip a stamp permanently.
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
    // Only a verified card this shop issued from this departure is this session's credential.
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
          .orderBy(...unshownOrder(desc(cards.issuedByShopAt), desc(cards.id)))
          .limit(1)
      : Promise.resolve([]),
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
    // Only the record reads this; the day, the dive-day count and fly-safe stay the whole boat's.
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

  // Sites only: depth, time and conditions are the diver's to write and a divemaster's to countersign.
  // Grouped per site: the guide is a statement about a place, not this dive.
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

  // First mention wins: a keepsake line, not a tally. The dive log leads (it is ordered), then the
  // rail taps most-seen first; the same claim from two surfaces is named once.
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

  // A rider and a snorkeler breathe no gas, so neither is told when they may fly.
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

  // One calendar day is one dive day (glossary **Dive day**).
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
          // The words stand only under one of this shop's own people.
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
    // Switched off, no album shows; every photo is kept for staff takedown.
    photos: row.diverPhotosEnabled ? photos : [],
    // A phone-only diver has no email for `startTipCheckout` to hand Stripe.
    canTip: row.tipsEnabled && Boolean(row.diverEmail) && canAcceptPayments(stripeAccount),
    currency: toShopCurrency(row.currency),
    visitCount,
  };
  return { data, latestTip };
}
