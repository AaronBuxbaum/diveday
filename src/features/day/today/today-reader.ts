import { and, eq, gte, inArray, lte, or } from "drizzle-orm";
import { listStaffCredentials } from "@/db/accounts/staff-credentials";
import {
  listBoardedAtAnyCheckpointByTrip,
  listDepartureCrewRollCallByTrip,
  listDepartureRollCallByTrip,
} from "@/db/boarding/manifests";
import { countWaitingDateInterests } from "@/db/bookings/interest-dates";
import { listOpenAnytimeWindows } from "@/db/bookings/interests";
import type { AppDb } from "@/db/client";
import { sharedWelcomeSeatsByTrip } from "@/db/day/welcome-cues";
import {
  listFitAdjustedReturns,
  listGearDueBack,
  listGearServiceDue,
  listOverdueGearReservations,
} from "@/db/gear/gear";
import { countUnansweredMessages } from "@/db/messages/inbound-messages";
import { listNotificationDeliveryIssues } from "@/db/messages/notification-deliveries";
import { openOrdersForBookings } from "@/db/money/orders";
import {
  canAcceptPayments,
  paymentsRestrictedSince,
  shopStripeAccountForRender,
} from "@/db/money/stripe-accounts";
import { listOwedSeatRefunds, listUnfinished } from "@/db/platform/unfinished";
import { todayBoatSafety } from "@/db/safety/boat-safety";
import { listUnfiledIncidentDrafts } from "@/db/safety/incident-reports";
import { shops, tripAssignments, trips } from "@/db/schema";
import { courseCrewCountsByTrip } from "@/db/training/course-crew-counts";
import { countShopTrips, listStaff, liveTrip } from "@/db/trips/trips";
import { readReviewsAwaitingModeration } from "@/features/after-the-dive/reviews";
import { type HorizonReadinessEvidence, inHorizonReadiness } from "@/features/boarding/blockers";
import { listRollCallGaps } from "@/features/boarding/roll-call-gaps";
import { listAgencyCheckableCards } from "@/features/certifications/agency-check";
import { openSnagsForShop } from "@/features/crew-and-boats/boat-snags";
import { readBoatWork } from "@/features/crew-and-boats/boat-work";
import { crewAwayByTrip } from "@/features/crew-and-boats/crew-away";
import { countOpenLostItems } from "@/features/day/lost-items";
import type { ShopClock } from "@/features/day/shop-clock";
import { listWorkOrdersNeedingAttention } from "@/features/gear/work-order-follow-up";
import { type HandledHelpRequest, listTodayHelpWork } from "@/features/messages/help-requests";
import { listOpenPaymentDisputes } from "@/features/money/payment-disputes";
import { latestTripStagesByTrip } from "@/features/trips/trip-stages";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  openUnitsActionText,
  unitsUnconfirmedDetailText,
  unitsUnconfirmedSubjectText,
} from "@/i18n/today-labels";
import type { Role } from "@/lib/accounts/authz";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { DEFAULT_DIVERS_PER_DIVEMASTER } from "@/lib/crew-and-boats/divemaster-ratio";
import { operationalWindow } from "@/lib/day/operational-window";
import { welcomeCueFor } from "@/lib/day/welcome-cue";
import { raisedOnTodayBefore } from "@/lib/platform/attempts";
import { emergencyCardHasNumbers } from "@/lib/safety/emergency-reference";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { shopDayBounds } from "@/lib/time/zoned";
import { meetsOnShopDay } from "@/lib/trips/trip-days";
import { filterActionsForRoles, isBlockedAboard, oneRowPerDiver, type TodayAction } from "./today";
import { pushCrewAwayRows } from "./today-crew-away-rows";
import { pushDepartureRows } from "./today-departure-rows";
import {
  blockedAboardOnBoatsOut,
  type CrewedSessionSummary,
  type DepartureSummary,
  departureCardFacts,
  seatWantedByTrip,
  standingCrewClashes,
  summarizeDepartures,
} from "./today-departure-summaries";
import { pushDeskRows } from "./today-desk-rows";
import { pushEquipmentRows } from "./today-equipment-rows";
import { pushBoatClashRows, pushRollCallRows } from "./today-roll-call-rows";
import type { TodayRowsContext } from "./today-rows-context";
import { pushShopRows } from "./today-shop-rows";
import { pushBoatSnagRows } from "./today-snag-rows";
import { forecastsForDepartures, highWindActions, owingSeatIds } from "./today-weather";

export type TodayWork = {
  departures: DepartureSummary[];
  actions: TodayAction[];
  /** Today's handled help requests, so Today can offer Reopen after the undo toast (issue #2939). */
  handledHelp: HandledHelpRequest[];
  /**
   * The high-wind rows, still arriving: the marine forecast is the one read
   * here that is not the database, so the queue answers without it and the
   * page streams these under their own `<Suspense>` (`highWindActions`).
   * Already filtered for the reader's roles; never rejects. Not in
   * {@link actions}, so no count on the page includes them.
   */
  highWind: Promise<TodayAction[]>;
  /**
   * Departures that have started and are not home: every started departure
   * the crew-clash read saw (issue #1814), plus every boat still out by its
   * roll call or clock, cancelled-after-boarding included (issue #2064). A
   * row about one that is no longer a station files at the desk rather than
   * into the week's count (`assembleDaySpine`).
   */
  outTripIds: string[];
  /**
   * Blocked divers aboard boats still out past the horizon (issue #2064), the
   * divers the `blocked_aboard` rows below name. Added to the nav badge and
   * the summary's blocked figure (`blockedOnNextBoatDay`).
   */
  blockedAboard: number;
  /** Shown only when nothing sails today, so the page still orients the crew. */
  nextDeparture: {
    tripId: string;
    title: string;
    startsAt: Date;
    booked: number;
    /** The seats on sale (`sellableSeats`), which the booked count is read against. */
    sellableCapacity: number;
  } | null;
  /**
   * The role lens's raw material (20260721-role-aware-landing): which of the
   * window's trips the signed-in person crews, and a per-session readiness
   * summary for the course sessions among them. Empty unless a personId was
   * passed.
   */
  crewedTripIds: string[];
  crewedSessions: CrewedSessionSummary[];
  availableStaff: { id: string; fullName: string; roles: string[] }[];
};

/** What the Today queue's one wave of reads answers. */
export type TodayWave = Awaited<ReturnType<typeof readTodayWave>>;

// **One wave.** Every read below takes only the shop, the window and the
// clock, so none waits on another: they used to run as this fan-out plus
// thirteen single reads one after another further down, each a round trip
// on the shop's most-opened page (code review 2026-10-10, item 2). The rows
// are still pushed in the order they always were; only the reads moved.
async function readTodayWave(
  db: AppDb,
  shopId: string,
  input: {
    now: Date;
    horizon: Date;
    timeZone: string;
    inWindow: HorizonReadinessEvidence["trips"];
    todayTrips: HorizonReadinessEvidence["trips"];
    meetingDays: HorizonReadinessEvidence["meetingDays"];
    todayTripIds: string[];
    todayLocal: string;
    bookingIdsByTrip: Map<string, string[]>;
    includeOpsAlerts: boolean;
    personId: string | undefined;
    /** The signed-in reader, for the rows only some roles may see (re-checked live). */
    viewerPersonId: string | undefined;
    owingBookingIds: string[];
    noOpenOrders: Map<string, { id: string; hostedInvoiceUrl: string | null }>;
  },
) {
  const {
    now,
    horizon,
    timeZone,
    inWindow,
    todayTrips,
    meetingDays,
    todayTripIds,
    todayLocal,
    bookingIdsByTrip,
    includeOpsAlerts,
    personId,
    viewerPersonId,
    owingBookingIds,
    noOpenOrders,
  } = input;
  // The shop's Stripe account, read at most once in this wave whoever asks
  // first: the owner's restricted-payments row and the payment rows' invoice
  // controls both read it. In a render it is also the page's own read
  // (`shopStripeAccountForRender`'s `cache()`).
  let accountRead: ReturnType<typeof shopStripeAccountForRender> | undefined;
  const stripeAccount = () => {
    accountRead ??= shopStripeAccountForRender(db, shopId);
    return accountRead;
  };
  const [
    departureRollCall,
    departureCrewRollCall,
    boatWork,
    seatWanted,
    courseCrewCounts,
    deliveryIssues,
    lastMinuteWindows,
    rollCallGaps,
    stagesByTrip,
    crewClashState,
    boardedAnywhere,
    sharedWelcomeSeats,
    { open: helpRequests, handled: handledHelp },
    rawStaff,
    credentialRows,
    { diveIntents, boatNames, crewByTrip, meetingWindows, plannedSites },
    boatsOut,
    opsAlerts,
    reviewsAwaiting,
    unanswered,
    openDateRequests,
    shopUnits,
    [overdueGear, dueBackGear, gearServiceDueRows, fitAdjustedReturns],
    boatSafety,
    workOrdersNeedingAttention,
    crewedAssignments,
    openOrders,
    unfiledIncidentDrafts,
    crewAway,
    boatSnags,
  ] = await Promise.all([
    // Each booking's latest departure result, not just a head count. The card
    // needs to tell "already aboard" from "still ashore" from "never left the
    // dock", and one number cannot (issue #698). Read through the one reader
    // that owns the question (`src/db/boarding/manifests/`) — a second hand-written
    // copy of this query used to live here, and only one of the two carried the
    // cancelled-booking guard.
    listDepartureRollCallByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    // The crew half of the same checkpoint. Read for the same reason the diver
    // half is — the card has to tell an accounted-for boat from one where
    // somebody may still be in the water, and the diver count alone cannot
    // (issue #789).
    listDepartureCrewRollCallByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    // The boat's work, one reader shared with the trip's own band
    // (`./boat-work`): sizes, nitrox, contacts and open orders per departure.
    readBoatWork(db, shopId, bookingIdsByTrip),
    seatWantedByTrip(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
    ),
    // Every trip in the window, not just course sessions (issue #732): the
    // shop's own divemaster target below reads the same counts for a fun
    // dive, and `courseCrewCountsByTrip`'s query has never actually been
    // course-scoped — only every caller of it, until now, was.
    courseCrewCountsByTrip(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
    ),
    listNotificationDeliveryIssues(db, shopId, { from: now, until: horizon }),
    // Who is even reachable by a blast. Not scoped to a trip: an entry is a
    // standing "I'm around these dates" preference, and which departures it
    // covers is arithmetic (`lastMinuteEntryMatchesTripDate`), done per trip
    // below against the same predicate the trip's own roster uses.
    listOpenAnytimeWindows(db, shopId),
    // Deliberately not derived from `inWindow`/`todayTrips`: those look only
    // forward, and a boat that is out or already came back is exactly what this
    // chases.
    listRollCallGaps(db, shopId, now),
    // One answer per boat in one pass, for the same reason the roll call reads
    // that way: a station-by-station read would be a query per departure.
    latestTripStagesByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    // Who is on two boats at once, on every departure the queue holds and on
    // every boat still out (H-20260916-may-one-hull-carry) — one batched read.
    standingCrewClashes(db, shopId, inWindow, now, timeZone),
    // Who is on each of today's boats for the blocked rows' "Aboard" mark: the
    // same any-checkpoint rule the boats-out path below reads, so a diver
    // picked up at the second site is aboard on both (issue #2142).
    listBoardedAtAnyCheckpointByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    // Who on today's boats said the crew may know it is their first trip, or
    // that they are back after a long gap (issue #1182, delight report D22).
    // Today's departures only: a cue is permission for one day, and a row about
    // Thursday's boat on Tuesday morning would be a badge with a date on it.
    sharedWelcomeSeatsByTrip(db, shopId, todayTripIds, now),
    listTodayHelpWork(db, shopId, todayTripIds, now),
    listStaff(db, shopId),
    listStaffCredentials(db, shopId),
    // What each card shows beyond readiness and the roll call - intents, hull,
    // crew - read the one way tomorrow's cards read it too.
    departureCardFacts(db, shopId, todayTrips, meetingDays),
    // Blocked divers aboard a boat that has left the horizon but is not back
    // (issue #2064).
    blockedAboardOnBoatsOut(db, shopId, timeZone, now, new Set(inWindow.map((trip) => trip.id))),
    // Owner/manager chores, read only for a caller that passes `includeOpsAlerts`.
    includeOpsAlerts
      ? Promise.all([
          // Each kind's Today cutoff from Today's own `now` (`ATTEMPT_RULES`).
          listUnfinished(db, shopId, "payment_operation", {
            olderThan: raisedOnTodayBefore("payment_operation", now),
          }),
          listUnfinished(db, shopId, "media_deletion", {
            olderThan: raisedOnTodayBefore("media_deletion", now),
          }),
          // The shop's cancellations and a diver's own, owed back: one statement.
          listOwedSeatRefunds(db, shopId, now),
          listOpenPaymentDisputes(db, shopId),
          stripeAccount().then(paymentsRestrictedSince),
        ])
      : null,
    readReviewsAwaitingModeration(db, shopId),
    countUnansweredMessages(db, shopId),
    // Open date requests count into the same unanswered row (issue #2658);
    // with date requests switched off, only course inquiries do.
    countWaitingDateInterests(db, shopId),
    db
      .select({
        unitsConfirmedAt: shops.unitsConfirmedAt,
        currency: shops.currency,
        depthUnit: shops.depthUnit,
        // The blank-card desk row (fifth loop, item 3) rides this read.
        emergencyReference: shops.emergencyReference,
        temperatureUnit: shops.temperatureUnit,
        // The Features switches whose rows this queue raises (Lost and found,
        // gear servicing): off, their rows are dropped after the wave.
        lostFoundEnabled: shops.lostFoundEnabled,
        workOrdersEnabled: shops.workOrdersEnabled,
      })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1)
      .then((rows) => rows[0]),
    Promise.all([
      listOverdueGearReservations(db, shopId, todayLocal),
      listGearDueBack(db, shopId, todayLocal),
      // Six days, not seven: dueAt below is the *shop-local* midnight of the due
      // date, and the queue's one-week-horizon invariant is measured in flat UTC
      // hours — a seventh local day can poke past it by a DST hour.
      listGearServiceDue(db, shopId, todayLocal, 6),
      // Bounded to the shop's own day on purpose (issue #1174, D14): a question
      // that came back every evening until somebody answered it would be a nag.
      // Asked once, tonight.
      listFitAdjustedReturns(db, shopId, shopDayBounds(now, timeZone)),
    ]),
    todayBoatSafety(db, shopId, {
      todayLocal,
      departures: todayTrips.flatMap((trip) =>
        trip.boatId ? [{ tripId: trip.id, boatId: trip.boatId }] : [],
      ),
    }),
    listWorkOrdersNeedingAttention(db, shopId, { todayLocal, timezone: timeZone }),
    // Which of the day's trips this person crews, when the caller asked.
    personId
      ? readerCrewedTrips(db, shopId, personId, {
          windowTripIds: inWindow.map((trip) => trip.id),
          dayStart: shopDayBounds(now, timeZone).from,
          now,
        })
      : null,
    // The payment rows' invoice controls (below): the open order behind each
    // owing seat, read only when the shop's own Stripe account can take a
    // charge. Every payment row is an owing seat in this window, so those
    // seats are the whole set to ask about, known before the wave —
    // this used to be two reads one after another after it (code review
    // 2026-10-11, item 26). The account is the page's own read, shared per
    // render (`shopStripeAccountForRender`).
    owingBookingIds.length === 0
      ? noOpenOrders
      : stripeAccount().then((account) =>
          canAcceptPayments(account)
            ? openOrdersForBookings(db, shopId, owingBookingIds)
            : noOpenOrders,
        ),
    // Incident reports started and never filed (safety sheet 2026-10-15, item
    // 3): read for a named reader only, and answered for owners and managers
    // only (`listUnfiledIncidentDrafts` re-reads their roles). A caller reading
    // the shop's whole day with nobody behind it (the digest) gets none.
    viewerPersonId ? listUnfiledIncidentDrafts(db, shopId, viewerPersonId) : [],
    // Who is rostered on a departure ahead and said they are away on a day it
    // meets (fourth review, item 12): the `crew_away` rows.
    crewAwayByTrip(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
      timeZone,
    ),
    // Problems a crew wrote against a boat's checklist, still open (fifth-loop
    // ideas, item 1): the `boat_snag` rows.
    openSnagsForShop(db, shopId, now),
  ]);
  return {
    departureRollCall,
    departureCrewRollCall,
    boatWork,
    seatWanted,
    courseCrewCounts,
    deliveryIssues,
    lastMinuteWindows,
    rollCallGaps,
    stagesByTrip,
    crewClashState,
    boardedAnywhere,
    sharedWelcomeSeats,
    helpRequests,
    handledHelp,
    rawStaff,
    credentialRows,
    diveIntents,
    boatNames,
    crewByTrip,
    meetingWindows,
    plannedSites,
    boatsOut,
    opsAlerts,
    reviewsAwaiting,
    unanswered,
    openDateRequests,
    shopUnits,
    overdueGear,
    dueBackGear,
    gearServiceDueRows,
    fitAdjustedReturns,
    boatSafety,
    workOrdersNeedingAttention,
    crewedAssignments,
    openOrders,
    unfiledIncidentDrafts,
    crewAway,
    boatSnags,
  };
}

export async function getTodayWork(
  db: AppDb,
  shopId: string,
  shopSlug: string,
  clock: ShopClock,
  /** When set, the result carries which in-window trips this person crews. */
  personId: string | undefined,
  /**
   * Resolves the blocked-diver rows' `detail`/`actionLabel` text
   * (`blockedDiverActions`, `src/features/day/today/today.ts`). The caller passes
   * its own request-locale translator.
   */
  t: StaffTranslator,
  /** Formats every departure time (`at()`). */
  locale = "en-US",
  /**
   * Stuck Stripe operations and failed photo-deletion retries (task 157) are
   * owner/manager chores — the same accountable gate Reports' monthly view
   * already uses (ADR 20260723-owner-reporting) — so they only join the queue
   * when a caller that has already checked `canViewShopReports` passes true.
   * Defaults false so every pre-existing caller (tests included) keeps
   * getting the diver-blocker-only queue.
   */
  includeOpsAlerts = false,
  /**
   * Precomputed horizon evidence from `inHorizonReadiness` (`./blockers`),
   * when the caller already ran the pass for another readiness surface in the
   * same request — the shop home passes it so its by-departure view doesn't
   * pay for the pipeline twice. Omitted, the queue runs its own.
   */
  evidence?: HorizonReadinessEvidence,
  /**
   * The shop's own divemaster target (`shops.divers_per_divemaster`), for the
   * `uncrewed_departure`/`crew_below_target` rows (issue #732). Defaults to
   * `DEFAULT_DIVERS_PER_DIVEMASTER` alongside `t`/`locale` above, for the same
   * reason: every pre-existing caller (tests included) keeps working
   * unchanged. The close-out surface's own read of this queue
   * (`src/features/day/today/closeout-reader.ts`) accepts that default rather than threading the
   * shop row the rest of the way down its call chain for a queue it only
   * reads as leftovers.
   */
  diversPerDivemaster: number | null = DEFAULT_DIVERS_PER_DIVEMASTER,
  /**
   * The viewer's roles, for filtering the action queue to the relevant audience
   * (issue #715). Multi-role viewers see the union; owners and managers see all.
   * Omitted, all actions are returned.
   */
  roles?: readonly Role[],
  /**
   * Whether to ask the marine forecast provider for the high-wind rows. A
   * caller that never reads `highWind` (the weekly digest) passes false: no
   * request goes out and `highWind` resolves to `[]`. Defaults true.
   */
  withForecast = true,
  /**
   * The signed-in reader, for the one row whose reading depends on who they
   * are rather than their JWT's roles: the unfiled incident reports, owners
   * and managers only, re-checked live. Omitted, that row is never raised.
   */
  viewerPersonId?: string,
): Promise<TodayWork & { actionsWithoutOpsAlerts: TodayAction[] }> {
  const { timeZone, now } = clock;
  // The one horizon every readiness surface shares (src/lib/day/operational-window.ts).
  const { to: horizon } = operationalWindow(now);
  // One batched readiness pass for the whole window, not one per trip. The
  // per-trip call issues about ten queries of its own, so a six-departure
  // morning was sixty round trips to render the shop's most-visited page;
  // `inHorizonReadiness` bounds the fetch with the already-existing keyset
  // page and answers readiness for every trip at once.
  const {
    trips: inWindow,
    upcoming,
    readinessByTrip,
    meetingDays: horizonMeetingDays,
  } = evidence ?? (await inHorizonReadiness(db, shopId, now));
  // Today is the clock's own day, the same exact pair `todaysDepartures` reads.
  // By meeting day (#2557): day two of a course is today's departure on day
  // two (`meetingWindowsByTrip`, read once for the whole horizon).
  const todayTrips = inWindow.filter((trip) =>
    meetsOnShopDay(trip, horizonMeetingDays.get(trip.id) ?? [], clock.day),
  );
  const bookingIdsByTrip = new Map(
    inWindow.map((trip) => [
      trip.id,
      (readinessByTrip.get(trip.id) ?? []).map((row) => row.booking.id),
    ]),
  );

  // The shop's own calendar day, for the register, boat-papers and bench reads.
  const todayLocal = calendarDateInTimezone(now, timeZone);
  const todayTripIds = todayTrips.map((trip) => trip.id);

  // The marine forecast for every booked departure inside the provider's
  // window, started here and **never awaited by the queue**: the high-wind rows
  // it raises go back as a promise of their own (`highWindActions`). Departures
  // to one site share one request (`fetchAutomatedMarineForecast` keys its
  // cache and its in-flight promise by site), and a failed or slow provider
  // answers null.
  const owingBookingIds = owingSeatIds(inWindow, readinessByTrip);
  const noOpenOrders = new Map<string, { id: string; hostedInvoiceUrl: string | null }>();
  const highWind = withForecast
    ? highWindActions(inWindow, forecastsForDepartures(db, inWindow, now), {
        shopSlug,
        timeZone,
        locale,
        t,
        roles,
      })
    : Promise.resolve<TodayAction[]>([]);

  // **One wave** (`readTodayWave`): every read takes only the shop, the
  // window and the clock, so none waits on another. Beside it, the cards a
  // "certification pending" row could check (H-20261008-cert-check-extension), read now rather than
  // after the queue is built so they cost no phase of their own: every diver
  // the evidence blocks on a pending card is asked about, a superset of the
  // rows that end up carrying the offer (`attachAgencyChecks` keeps theirs).
  const [waveRead, agencyCheckCards, lostItemsFound] = await Promise.all([
    readTodayWave(db, shopId, {
      now,
      horizon,
      timeZone,
      inWindow,
      todayTrips,
      meetingDays: horizonMeetingDays,
      todayTripIds,
      todayLocal,
      bookingIdsByTrip,
      includeOpsAlerts,
      personId,
      viewerPersonId,
      owingBookingIds,
      noOpenOrders,
    }),
    listAgencyCheckableCards(db, {
      shopId,
      personIds: agencyCheckCandidates(readinessByTrip),
    }),
    // The found items waiting (fifth loop, item 7), beside the wave.
    countOpenLostItems(db, shopId, now),
  ]);
  // A feature the shop switched off on the Features page raises no row: the
  // reads above ran beside the shop row that says so, and what they found is
  // still there for when it is switched back on (`shop-features.ts`).
  // Gear servicing off keeps the shop's own units' late tickets: their service
  // is fleet safety, and the row opens the unit on the register instead.
  const wave =
    waveRead.shopUnits?.workOrdersEnabled === false
      ? {
          ...waveRead,
          workOrdersNeedingAttention: waveRead.workOrdersNeedingAttention
            .filter((row) => row.fleetUnitId !== null)
            .map((row) => ({ ...row, benchClosed: true as const })),
        }
      : waveRead;
  const lostItemsWaiting = waveRead.shopUnits?.lostFoundEnabled === false ? 0 : lostItemsFound;
  const {
    departureRollCall,
    departureCrewRollCall,
    stagesByTrip,
    crewClashState,
    helpRequests,
    handledHelp,
    rawStaff,
    diveIntents,
    boatNames,
    crewByTrip,
    meetingWindows,
    plannedSites,
    boatsOut,
    shopUnits,
    crewedAssignments,
    crewAway,
  } = wave;

  const helpRequestsByTrip = new Map<string, typeof helpRequests>();
  for (const request of helpRequests) {
    const requests = helpRequestsByTrip.get(request.tripId) ?? [];
    requests.push(request);
    helpRequestsByTrip.set(request.tripId, requests);
  }

  const availableStaff = rawStaff.map((s) => ({
    id: s.person.id,
    fullName: s.person.fullName,
    roles: s.roles,
  }));

  const actions: TodayAction[] = [];
  const rows: TodayRowsContext = {
    wave,
    inWindow,
    readinessByTrip,
    todayTrips,
    todayLocal,
    shopSlug,
    timeZone,
    locale,
    t,
    now,
    diversPerDivemaster,
    helpRequestsByTrip,
  };

  pushRollCallRows(actions, rows);
  pushBoatClashRows(actions, rows);

  pushCrewAwayRows(actions, rows);

  pushBoatSnagRows(actions, rows);

  pushDepartureRows(actions, rows);

  const opsActionIds = pushShopRows(actions, rows);

  // **The one first-run question a trading shop can still have open.**
  //
  // `units_confirmed_at` was read in exactly one place — the first-run
  // checklist on this page — and that checklist stops rendering at the shop's
  // first departure, which is step 4 of the same checklist. So a shop that
  // scheduled a trip before opening the Units row was never asked again and the
  // column stayed null for life, while the shop traded on a currency derived
  // from its timezone at sign-up. Currency is what a diver's card is charged
  // in, so a Cozumel shop could be selling in dollars having never been asked
  // (issue #835; Aaron chose this over a quieter badge in Settings, which only
  // the population least likely to need it would ever see).
  //
  // **Only once the checklist has gone**, which is the whole point: a shop
  // still being walked through setup is already being asked this, on the same
  // screen, as step 3. Asking twice at once would be noise, and the queue's
  // empty state is deliberately suppressed while the checklist is up (issue
  // #711), so a row here would drag it back onto a shop with no board.
  //
  // A shop with no departure is in its first morning, where the checklist asks;
  // a shop with departures whose checklist still stands has this row dropped by
  // `getShopHome`, so the question is never on screen twice. It only runs for a
  // shop that has not answered — a confirmed shop pays nothing.
  //
  // Self-gating like the gear rows below: answering the question empties the
  // row permanently, and a shop that answered it during onboarding never sees
  // one at all.
  if (shopUnits && !shopUnits.unitsConfirmedAt && (await countShopTrips(db, shopId)) > 0) {
    actions.push({
      id: "units:unconfirmed",
      kind: "units_unconfirmed",
      urgency: "later",
      // **Both guesses, and what to do about them.** The row used to ask the
      // question ("Which currency and depth unit does this shop work in?") and
      // then spend three clauses explaining where the guess came from. The two
      // derived values *are* the question, so the row states them.
      subject: unitsUnconfirmedSubjectText(t, {
        currency: shopUnits.currency.toUpperCase(),
        depthUnit: shopUnits.depthUnit,
        temperatureUnit: shopUnits.temperatureUnit,
      }),
      context: null,
      detail: unitsUnconfirmedDetailText(t),
      actionLabel: openUnitsActionText(t),
      href: `/shop/${shopSlug}/settings#units`,
      dueAt: null,
    });
  }

  pushEquipmentRows(actions, rows);

  pushDeskRows(actions, rows, {
    // A shop row that is not there has no card to warn about.
    emergencyCardHasNumbers: shopUnits
      ? emergencyCardHasNumbers(shopUnits.emergencyReference)
      : true,
    lostItemsWaiting,
  });

  // **Who to say hello to** rides on the card (fifth loop, item 10): one line
  // per departure, gone an hour after the boat is home because
  // `welcomeCueFor` stops returning a cue there.
  const departures = summarizeDepartures(
    todayTrips,
    {
      readinessByTrip,
      departureRollCall,
      departureCrewRollCall,
      stagesByTrip,
      diveIntents,
      boatNames,
      crewByTrip,
      meetingWindows,
      plannedSites,
    },
    now,
    timeZone,
  ).map((departure) => ({
    ...departure,
    welcome: (wave.sharedWelcomeSeats.get(departure.tripId) ?? []).flatMap((seat) => {
      const cue = welcomeCueFor({
        sharedAt: seat.sharedAt,
        lastDivedAt: seat.lastDivedAt,
        nonDiver: seat.nonDiver,
        diveDayCount: seat.diveDayCount,
        tripEndsAt: departure.endsAt,
        now,
      });
      return cue ? [{ name: seat.personName, cue }] : [];
    }),
  }));

  const next = todayTrips.length === 0 ? upcoming[0] : null;

  let crewedTripIds: string[] = [];
  let crewedSessions: CrewedSessionSummary[] = [];
  if (crewedAssignments) {
    const crewed = new Set(crewedAssignments.map((row) => row.tripId));
    // Every crewed trip, not only the window's: the dawn boat still out is a
    // card on the spine the window no longer holds (fourth review, item 14).
    crewedTripIds = [...crewed];
    crewedSessions = inWindow
      .filter((trip) => trip.course && crewed.has(trip.id))
      .map((trip) => {
        const rows = readinessByTrip.get(trip.id) ?? [];
        return {
          tripId: trip.id,
          title: trip.title,
          courseTitle: trip.course?.title ?? null,
          startsAt: trip.startsAt,
          booked: trip.booked,
          ready: rows.filter((row) => row.readiness.status === "ready").length,
          blocked: rows.filter((row) => row.readiness.status === "blocked").length,
          away: crewAway.get(trip.id)?.find((entry) => entry.personId === personId)?.blocks ?? [],
        };
      });
  }

  // **Each diver once per boat** (UX delight sheet 2026-10-22, item 4): folded
  // after the role filter, so a row names only the gaps its reader may see.
  const visibleActions = oneRowPerDiver(
    attachAgencyChecks(filterActionsForRoles(actions, roles), agencyCheckCards),
    t,
  );

  return {
    departures,
    actions: visibleActions,
    // Project before folding: staff never receive an owner-only row or its count.
    actionsWithoutOpsAlerts:
      opsActionIds.size === 0
        ? visibleActions
        : oneRowPerDiver(
            attachAgencyChecks(
              filterActionsForRoles(
                actions.filter((action) => !opsActionIds.has(action.id)),
                roles,
              ),
              agencyCheckCards,
            ),
            t,
          ),
    handledHelp,
    highWind,
    outTripIds: [
      ...new Set([...crewClashState.outTripIds, ...boatsOut.out.map((trip) => trip.id)]),
    ],
    blockedAboard: boatsOut.blocked.filter((row) => isBlockedAboard(row.readiness.blockers)).length,
    nextDeparture: next
      ? {
          title: next.title,
          startsAt: next.startsAt,
          tripId: next.id,
          booked: next.booked,
          sellableCapacity: next.sellableCapacity,
        }
      : null,
    crewedTripIds,
    crewedSessions,
    availableStaff,
  };
}

/**
 * **Which of the day's departures the reader crews** (fourth review, item 14):
 * the queue's own window, and every departure that has sailed since the shop's
 * day began. The window looks only forward, so the captain's dawn boat, still
 * out with them aboard, lost its "You're crewing" mark the moment it sailed
 * while the 1:30 PM card kept its own. The mark follows the assignment, not
 * the window.
 */
function readerCrewedTrips(
  db: AppDb,
  shopId: string,
  personId: string,
  input: { windowTripIds: readonly string[]; dayStart: Date; now: Date },
): Promise<{ tripId: string }[]> {
  const sailedToday = and(gte(trips.startsAt, input.dayStart), lte(trips.startsAt, input.now));
  return db
    .select({ tripId: tripAssignments.tripId })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .where(
      and(
        eq(tripAssignments.personId, personId),
        eq(trips.shopId, shopId),
        liveTrip(),
        input.windowTripIds.length > 0
          ? or(inArray(trips.id, [...input.windowTripIds]), sailedToday)
          : sailedToday,
      ),
    );
}

/**
 * **The cards a "certification pending" row can check from Today** (H-20261008-cert-check-extension).
 * The queue names the diver (`diverBlockerAction`); this reads which of their
 * cards the DiveDay browser extension could look up, by the same rule as the
 * action that judges the check (`listAgencyCheckableCards`), and drops the
 * offer from a row whose diver holds none.
 */
export async function withAgencyChecks(
  db: AppDb,
  shopId: string,
  actions: TodayAction[],
): Promise<TodayAction[]> {
  const personIds = actions.flatMap((action) =>
    action.agencyCheck ? [action.agencyCheck.personId] : [],
  );
  if (personIds.length === 0) return actions;
  return attachAgencyChecks(actions, await listAgencyCheckableCards(db, { shopId, personIds }));
}

/**
 * Who on the window's seats a "certification pending" row could name: blocked
 * on a pending card, and not a held seat (`diverBlockerAction` offers no check
 * to one until a staffer confirms who is standing there).
 */
function agencyCheckCandidates(
  readinessByTrip: HorizonReadinessEvidence["readinessByTrip"],
): string[] {
  const personIds: string[] = [];
  for (const rows of readinessByTrip.values()) {
    for (const row of rows) {
      const codes = row.readiness.blockers.map((blocker) => blocker.code);
      if (codes.includes("certification_pending") && !codes.includes("identity_unconfirmed")) {
        personIds.push(row.person.id);
      }
    }
  }
  return personIds;
}

/** Fills each row's offer from the cards read, and drops it where the diver holds none. */
function attachAgencyChecks(
  actions: TodayAction[],
  cards: ReadonlyMap<string, AgencyCheckableCard[]>,
): TodayAction[] {
  return actions.map((action) => {
    if (!action.agencyCheck) return action;
    const { agencyCheck, ...rest } = action;
    const found = cards.get(agencyCheck.personId);
    return found
      ? { ...rest, agencyCheck: { personId: agencyCheck.personId, cards: found } }
      : rest;
  });
}
