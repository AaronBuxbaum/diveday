import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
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
import { shops, tripAssignments, tripsWithDeleted } from "@/db/schema";
import { courseCrewCountsByTrip } from "@/db/training/course-crew-counts";
import { countShopTrips, listStaff } from "@/db/trips/trips";
import { readReviewsAwaitingModeration } from "@/features/after-the-dive/reviews";
import { type HorizonReadinessEvidence, inHorizonReadiness } from "@/features/boarding/blockers";
import { listRollCallGaps } from "@/features/boarding/roll-call-gaps";
import { listAgencyCheckableCards } from "@/features/certifications/agency-check";
import { openSnagsForShop } from "@/features/crew-and-boats/boat-snags";
import { readBoatWork } from "@/features/crew-and-boats/boat-work";
import { crewAwayByTrip } from "@/features/crew-and-boats/crew-away";
import { DEFAULT_DIVERS_PER_DIVEMASTER } from "@/features/crew-and-boats/divemaster-ratio";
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
} from "@/i18n/today-office-labels";
import type { Role } from "@/lib/accounts/authz";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { operationalWindow } from "@/lib/day/operational-window";
import { welcomeCueFor } from "@/lib/day/welcome-cue";
import { raisedOnTodayBefore } from "@/lib/platform/attempts";
import { settingsFragmentHref } from "@/lib/platform/settings-fragments";
import { emergencyCardHasNumbers } from "@/lib/safety/emergency-reference";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { shopDayBounds } from "@/lib/time/zoned";
import { meetsOnShopDay } from "@/lib/trips/trip-days";
import { filterActionsForRoles, isBlockedAboard, oneRowPerDiver, type TodayAction } from "./today";
import { pushCoverNeededRows } from "./today-cover-needed-rows";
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
  handledHelp: HandledHelpRequest[];
  /** High-wind rows stream separately (`highWindActions`): the forecast is the one non-database read. Never rejects; not in {@link actions}, so no count includes them. */
  highWind: Promise<TodayAction[]>;
  /** Started and not home, cancelled-after-boarding included; a row about one that is no longer a station files at the desk (`assembleDaySpine`). */
  outTripIds: string[];
  /** Blocked divers aboard boats out past the horizon; added to the nav badge and the summary's blocked figure. */
  blockedAboard: number;
  nextDeparture: {
    tripId: string;
    title: string;
    startsAt: Date;
    booked: number;
    sellableCapacity: number;
  } | null;
  /** The role lens's material (20260721-role-aware-landing); empty unless a personId was passed. */
  crewedTripIds: string[];
  crewedSessions: CrewedSessionSummary[];
  availableStaff: { id: string; fullName: string; roles: string[] }[];
};

export type TodayWave = Awaited<ReturnType<typeof readTodayWave>>;

type TodayWaveInput = {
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
  viewerPersonId: string | undefined;
  owingBookingIds: string[];
  noOpenOrders: Map<string, { id: string; hostedInvoiceUrl: string | null }>;
};

/** What the departures in the window and on the water say. */
async function readDepartureWave(db: AppDb, shopId: string, input: TodayWaveInput) {
  const {
    now,
    timeZone,
    inWindow,
    todayTrips,
    meetingDays,
    todayTripIds,
    todayLocal,
    bookingIdsByTrip,
    personId,
  } = input;
  const [
    departureRollCall,
    departureCrewRollCall,
    boatWork,
    seatWanted,
    courseCrewCounts,
    rollCallGaps,
    stagesByTrip,
    crewClashState,
    boardedAnywhere,
    sharedWelcomeSeats,
    { open: helpRequests, handled: handledHelp },
    { diveIntents, boatNames, crewByTrip, meetingWindows, plannedSites },
    boatsOut,
    boatSafety,
    crewedAssignments,
    crewAway,
    boatSnags,
  ] = await Promise.all([
    // Each booking's latest departure result: "aboard", "ashore" and "never left the dock" need more than a count. Through the one reader, which carries the cancelled-booking guard.
    listDepartureRollCallByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    // The crew half: the diver count alone cannot tell an accounted-for boat from one with somebody in the water.
    listDepartureCrewRollCallByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    readBoatWork(db, shopId, bookingIdsByTrip),
    seatWantedByTrip(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
    ),
    // Every trip, not only courses: the divemaster target reads the same counts for a fun dive.
    courseCrewCountsByTrip(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
    ),
    // Not from `inWindow`/`todayTrips`, which look only forward: a boat out or back is what this chases.
    listRollCallGaps(db, shopId, now),
    latestTripStagesByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    standingCrewClashes(db, shopId, inWindow, now, timeZone),
    // The same any-checkpoint rule as the boats-out path, so a second-site pickup is aboard on both.
    listBoardedAtAnyCheckpointByTrip(
      db,
      shopId,
      todayTrips.map((trip) => trip.id),
    ),
    // Today's departures only: a welcome cue is permission for one day.
    sharedWelcomeSeatsByTrip(db, shopId, todayTripIds, now),
    listTodayHelpWork(db, shopId, todayTripIds, now),
    departureCardFacts(db, shopId, todayTrips, meetingDays),
    blockedAboardOnBoatsOut(db, shopId, timeZone, now, new Set(inWindow.map((trip) => trip.id))),
    todayBoatSafety(db, shopId, {
      todayLocal,
      departures: todayTrips.flatMap((trip) =>
        trip.boatId ? [{ tripId: trip.id, boatId: trip.boatId }] : [],
      ),
    }),
    personId
      ? readerCrewedTrips(db, shopId, personId, {
          windowTripIds: inWindow.map((trip) => trip.id),
          dayStart: shopDayBounds(now, timeZone).from,
          now,
        })
      : null,
    crewAwayByTrip(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
      timeZone,
    ),
    openSnagsForShop(db, shopId, now),
  ]);
  return {
    departureRollCall,
    departureCrewRollCall,
    boatWork,
    seatWanted,
    courseCrewCounts,
    rollCallGaps,
    stagesByTrip,
    crewClashState,
    boardedAnywhere,
    sharedWelcomeSeats,
    helpRequests,
    handledHelp,
    diveIntents,
    boatNames,
    crewByTrip,
    meetingWindows,
    plannedSites,
    boatsOut,
    boatSafety,
    crewedAssignments,
    crewAway,
    boatSnags,
  };
}

/** What the shop owes or is owed, whatever is sailing. */
async function readShopWave(db: AppDb, shopId: string, input: TodayWaveInput) {
  const {
    now,
    horizon,
    timeZone,
    todayLocal,
    includeOpsAlerts,
    viewerPersonId,
    owingBookingIds,
    noOpenOrders,
  } = input;
  // The Stripe account, read at most once per wave and shared with the render (`shopStripeAccountForRender`'s `cache()`).
  let accountRead: ReturnType<typeof shopStripeAccountForRender> | undefined;
  const stripeAccount = () => {
    accountRead ??= shopStripeAccountForRender(db, shopId);
    return accountRead;
  };
  const [
    deliveryIssues,
    lastMinuteWindows,
    rawStaff,
    credentialRows,
    opsAlerts,
    reviewsAwaiting,
    unanswered,
    openDateRequests,
    shopUnits,
    [overdueGear, dueBackGear, gearServiceDueRows, fitAdjustedReturns],
    workOrdersNeedingAttention,
    openOrders,
    unfiledIncidentDrafts,
  ] = await Promise.all([
    listNotificationDeliveryIssues(db, shopId, { from: now, until: horizon }),
    // An entry is a standing date preference; which departures it covers is per trip (`lastMinuteEntryMatchesTripDate`).
    listOpenAnytimeWindows(db, shopId),
    listStaff(db, shopId),
    listStaffCredentials(db, shopId),
    includeOpsAlerts
      ? Promise.all([
          listUnfinished(db, shopId, "payment_operation", {
            olderThan: raisedOnTodayBefore("payment_operation", now),
          }),
          listUnfinished(db, shopId, "media_deletion", {
            olderThan: raisedOnTodayBefore("media_deletion", now),
          }),
          listOwedSeatRefunds(db, shopId, now),
          listOpenPaymentDisputes(db, shopId),
          stripeAccount().then(paymentsRestrictedSince),
        ])
      : null,
    readReviewsAwaitingModeration(db, shopId),
    countUnansweredMessages(db, shopId),
    // With date requests switched off, only course inquiries count.
    countWaitingDateInterests(db, shopId),
    db
      .select({
        unitsConfirmedAt: shops.unitsConfirmedAt,
        currency: shops.currency,
        depthUnit: shops.depthUnit,
        emergencyReference: shops.emergencyReference,
        temperatureUnit: shops.temperatureUnit,
        // Feature switches (Lost and found, gear servicing): off, their rows are dropped after the wave.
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
      // Six days, not seven: `dueAt` is a shop-local midnight, and a seventh local day can pass the UTC one-week horizon by a DST hour.
      listGearServiceDue(db, shopId, todayLocal, 6),
      // The shop's own day only: asked once, tonight, never a nag.
      listFitAdjustedReturns(db, shopId, shopDayBounds(now, timeZone)),
    ]),
    listWorkOrdersNeedingAttention(db, shopId, { todayLocal, timezone: timeZone }),
    // Invoice controls: the open order behind each owing seat, read only when the shop's Stripe account can charge; the seats are known before the wave.
    owingBookingIds.length === 0
      ? noOpenOrders
      : stripeAccount().then((account) =>
          canAcceptPayments(account)
            ? openOrdersForBookings(db, shopId, owingBookingIds)
            : noOpenOrders,
        ),
    // For a named reader only; owners and managers only, re-checked live. The digest gets none.
    viewerPersonId ? listUnfiledIncidentDrafts(db, shopId, viewerPersonId) : [],
  ]);
  return {
    deliveryIssues,
    lastMinuteWindows,
    rawStaff,
    credentialRows,
    opsAlerts,
    reviewsAwaiting,
    unanswered,
    openDateRequests,
    shopUnits,
    overdueGear,
    dueBackGear,
    gearServiceDueRows,
    fitAdjustedReturns,
    workOrdersNeedingAttention,
    openOrders,
    unfiledIncidentDrafts,
  };
}

// One wave: every read takes only the shop, the window and the clock, so none waits on another.
async function readTodayWave(db: AppDb, shopId: string, input: TodayWaveInput) {
  const [departureReads, shopReads] = await Promise.all([
    readDepartureWave(db, shopId, input),
    readShopWave(db, shopId, input),
  ]);
  return { ...departureReads, ...shopReads };
}

function withSwitchedOffRowsDropped(
  waveRead: Awaited<ReturnType<typeof readTodayWave>>,
  lostItemsFound: number,
) {
  // A switched-off feature raises no row; its data stays (`shop-features.ts`). Gear servicing off keeps the shop's own units' late tickets: fleet safety.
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
  return { wave, lostItemsWaiting };
}

async function composeTodayActions(
  db: AppDb,
  shopId: string,
  rows: TodayRowsContext,
  lostItemsWaiting: number,
) {
  const { shopSlug, t } = rows;
  const { shopUnits } = rows.wave;
  const actions: TodayAction[] = [];
  pushRollCallRows(actions, rows);
  pushBoatClashRows(actions, rows);

  pushCoverNeededRows(actions, rows);
  pushCrewAwayRows(actions, rows);

  pushBoatSnagRows(actions, rows);

  pushDepartureRows(actions, rows);

  const opsActionIds = pushShopRows(actions, rows);

  // The one first-run question a trading shop can still have open: currency is what a diver's card is charged in, and the checklist stops at the first departure.
  // Only once the checklist is gone, so it is never asked twice at once (`getShopHome` drops it otherwise). Answering empties it permanently.
  if (shopUnits && !shopUnits.unitsConfirmedAt && (await countShopTrips(db, shopId)) > 0) {
    actions.push({
      id: "units:unconfirmed",
      kind: "units_unconfirmed",
      urgency: "later",
      // The two derived values are the question, so the row states them.
      subject: unitsUnconfirmedSubjectText(t, {
        currency: shopUnits.currency.toUpperCase(),
        depthUnit: shopUnits.depthUnit,
        temperatureUnit: shopUnits.temperatureUnit,
      }),
      context: null,
      detail: unitsUnconfirmedDetailText(t),
      actionLabel: openUnitsActionText(t),
      href: settingsFragmentHref(shopSlug, "units"),
      dueAt: null,
    });
  }

  pushEquipmentRows(actions, rows);

  pushDeskRows(actions, rows, {
    emergencyCardHasNumbers: shopUnits
      ? emergencyCardHasNumbers(shopUnits.emergencyReference)
      : true,
    lostItemsWaiting,
  });

  return { actions, opsActionIds };
}

function departuresWithWelcome(
  wave: TodayWave,
  input: {
    todayTrips: HorizonReadinessEvidence["trips"];
    readinessByTrip: HorizonReadinessEvidence["readinessByTrip"];
    now: Date;
    timeZone: string;
  },
): DepartureSummary[] {
  const { todayTrips, readinessByTrip, now, timeZone } = input;
  const {
    departureRollCall,
    departureCrewRollCall,
    stagesByTrip,
    diveIntents,
    boatNames,
    crewByTrip,
    meetingWindows,
    plannedSites,
  } = wave;
  // One welcome line per departure, gone an hour after the boat is home (`welcomeCueFor`).
  return summarizeDepartures(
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
}

/** The reader's own trips and course sessions; empty without a personId. */
function crewedByReader(
  wave: TodayWave,
  input: {
    inWindow: HorizonReadinessEvidence["trips"];
    readinessByTrip: HorizonReadinessEvidence["readinessByTrip"];
    personId: string | undefined;
  },
) {
  const { inWindow, readinessByTrip, personId } = input;
  const { crewedAssignments, crewAway } = wave;
  let crewedTripIds: string[] = [];
  let crewedSessions: CrewedSessionSummary[] = [];
  if (crewedAssignments) {
    const crewed = new Set(crewedAssignments.map((row) => row.tripId));
    // Every crewed trip, not only the window's: the dawn boat still out is a card the window no longer holds.
    crewedTripIds = [...crewed];
    crewedSessions = inWindow
      .filter((trip) => trip.course && crewed.has(trip.id))
      .map((trip) => {
        const departureRows = readinessByTrip.get(trip.id) ?? [];
        return {
          tripId: trip.id,
          title: trip.title,
          courseTitle: trip.course?.title ?? null,
          startsAt: trip.startsAt,
          booked: trip.booked,
          ready: departureRows.filter((row) => row.readiness.status === "ready").length,
          blocked: departureRows.filter((row) => row.readiness.status === "blocked").length,
          away: crewAway.get(trip.id)?.find((entry) => entry.personId === personId)?.blocks ?? [],
          coverAsked:
            wave.courseCrewCounts
              .get(trip.id)
              ?.cover.some((entry) => entry.personId === personId) ?? false,
        };
      });
  }

  return { crewedTripIds, crewedSessions };
}

/** Folded after the role filter, so a row names only the gaps its reader may see. */
function visibleTodayActions(
  actions: TodayAction[],
  {
    opsActionIds,
    roles,
    agencyCheckCards,
    t,
  }: {
    opsActionIds: ReadonlySet<string>;
    roles: readonly Role[] | undefined;
    agencyCheckCards: ReadonlyMap<string, AgencyCheckableCard[]>;
    t: StaffTranslator;
  },
) {
  const fold = (rows: TodayAction[]) =>
    oneRowPerDiver(attachAgencyChecks(filterActionsForRoles(rows, roles), agencyCheckCards), t);
  const visibleActions = fold(actions);
  return {
    actions: visibleActions,
    actionsWithoutOpsAlerts:
      opsActionIds.size === 0
        ? visibleActions
        : fold(actions.filter((action) => !opsActionIds.has(action.id))),
  };
}

function nextDepartureOf(next: HorizonReadinessEvidence["upcoming"][number] | null | undefined) {
  return next
    ? {
        title: next.title,
        startsAt: next.startsAt,
        tripId: next.id,
        booked: next.booked,
        sellableCapacity: next.sellableCapacity,
      }
    : null;
}

function highWindRows(
  db: AppDb,
  inWindow: HorizonReadinessEvidence["trips"],
  now: Date,
  options: Parameters<typeof highWindActions>[2] & { withForecast: boolean },
): Promise<TodayAction[]> {
  const { withForecast, ...words } = options;
  return withForecast
    ? highWindActions(inWindow, forecastsForDepartures(db, inWindow, now), words)
    : Promise.resolve([]);
}

export async function getTodayWork(
  db: AppDb,
  {
    shopId,
    shopSlug,
    clock,
    personId,
    t,
    locale = "en-US",
    includeOpsAlerts = false,
    evidence,
    diversPerDivemaster = DEFAULT_DIVERS_PER_DIVEMASTER,
    roles,
    withForecast = true,
    viewerPersonId,
  }: {
    shopId: string;
    shopSlug: string;
    clock: ShopClock;
    personId: string | undefined;
    /** Text for the blocked-diver rows (`blockedDiverActions`), in the caller's request locale. */
    t: StaffTranslator;
    locale?: string;
    /** Owner/manager chores (ADR 20260723-owner-reporting): true only from a caller that already checked `can(…, "viewShopReports")`. */
    includeOpsAlerts?: boolean;
    /** Horizon evidence from `inHorizonReadiness` when the caller already ran it this request; omitted, the queue runs its own. */
    evidence?: HorizonReadinessEvidence;
    /** The shop's divemaster target (`shops.divers_per_divemaster`), defaulted so callers like the close-out reader need not thread the shop row. */
    diversPerDivemaster?: number | null;
    /** Multi-role viewers see the union; owners and managers see all. Omitted, everything. */
    roles?: readonly Role[];
    /** False for a caller that never reads `highWind` (the weekly digest): no request goes out. */
    withForecast?: boolean;
    /** For the unfiled incident reports row, re-checked live rather than from the JWT. Omitted, never raised. */
    viewerPersonId?: string;
  },
): Promise<TodayWork & { actionsWithoutOpsAlerts: TodayAction[] }> {
  const { timeZone, now } = clock;
  const { to: horizon } = operationalWindow(now);
  // One batched readiness pass for the window; per trip it is about ten queries each.
  const {
    trips: inWindow,
    upcoming,
    readinessByTrip,
    meetingDays: horizonMeetingDays,
  } = evidence ?? (await inHorizonReadiness(db, shopId, now));
  // Today is the clock's own day, by meeting day (`meetingWindowsByTrip`).
  const todayTrips = inWindow.filter((trip) =>
    meetsOnShopDay(trip, horizonMeetingDays.get(trip.id) ?? [], clock.day),
  );
  const bookingIdsByTrip = new Map(
    inWindow.map((trip) => [
      trip.id,
      (readinessByTrip.get(trip.id) ?? []).map((row) => row.booking.id),
    ]),
  );

  const todayLocal = calendarDateInTimezone(now, timeZone);
  const todayTripIds = todayTrips.map((trip) => trip.id);

  // The forecast is never awaited by the queue (`highWindActions`); one request per site, and a failed provider answers null.
  const owingBookingIds = owingSeatIds(inWindow, readinessByTrip);
  const noOpenOrders = new Map<string, { id: string; hostedInvoiceUrl: string | null }>();
  const highWind = highWindRows(db, inWindow, now, {
    withForecast,
    shopSlug,
    timeZone,
    locale,
    t,
    roles,
  });

  // Beside the wave, the cards a "certification pending" row could check (H-20261008-cert-check-extension): a superset; `attachAgencyChecks` keeps theirs.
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
    countOpenLostItems(db, shopId, now),
  ]);
  const { wave, lostItemsWaiting } = withSwitchedOffRowsDropped(waveRead, lostItemsFound);
  const { crewClashState, helpRequests, handledHelp, rawStaff, boatsOut } = wave;

  const helpRequestsByTrip = Map.groupBy(helpRequests, (request) => request.tripId);

  const availableStaff = rawStaff.map((s) => ({
    id: s.person.id,
    fullName: s.person.fullName,
    roles: s.roles,
  }));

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

  const { actions, opsActionIds } = await composeTodayActions(db, shopId, rows, lostItemsWaiting);

  const departures = departuresWithWelcome(wave, { todayTrips, readinessByTrip, now, timeZone });

  const next = todayTrips.length === 0 ? upcoming[0] : null;

  const { crewedTripIds, crewedSessions } = crewedByReader(wave, {
    inWindow,
    readinessByTrip,
    personId,
  });

  const visible = visibleTodayActions(actions, { opsActionIds, roles, agencyCheckCards, t });

  return {
    departures,
    ...visible,
    handledHelp,
    highWind,
    outTripIds: [
      ...new Set([...crewClashState.outTripIds, ...boatsOut.out.map((trip) => trip.id)]),
    ],
    blockedAboard: boatsOut.blocked.filter((row) => isBlockedAboard(row.readiness.blockers)).length,
    nextDeparture: nextDepartureOf(next),
    crewedTripIds,
    crewedSessions,
    availableStaff,
  };
}

/** The window plus every departure sailed since the shop day began, so the crewing mark follows the assignment, not the window. */
function readerCrewedTrips(
  db: AppDb,
  shopId: string,
  personId: string,
  input: { windowTripIds: readonly string[]; dayStart: Date; now: Date },
): Promise<{ tripId: string }[]> {
  const sailedToday = and(
    gte(tripsWithDeleted.startsAt, input.dayStart),
    lte(tripsWithDeleted.startsAt, input.now),
  );
  return db
    .select({ tripId: tripAssignments.tripId })
    .from(tripAssignments)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripAssignments.tripId))
    .where(
      and(
        eq(tripAssignments.personId, personId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
        input.windowTripIds.length > 0
          ? or(inArray(tripsWithDeleted.id, [...input.windowTripIds]), sailedToday)
          : sailedToday,
      ),
    );
}

/** Which of a diver's cards the browser extension could look up (H-20261008-cert-check-extension), by `listAgencyCheckableCards`; no card, no offer. */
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

/** Blocked on a pending card and not a held seat (`diverBlockerAction` offers no check until a staffer confirms who is there). */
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
