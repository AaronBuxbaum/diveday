import { staffTranslator } from "@/i18n/staff-messages";
import type { TodayAction } from "./today";
import type { TodayWave } from "./today-reader";
import type { TodayRowsContext } from "./today-rows-context";

/** The frozen test clock's moment: a Tuesday morning in Key Largo. */
export const NOW = new Date("2026-07-21T13:30:00Z");

function quietWave(overrides: Partial<TodayWave>): TodayWave {
  return {
    departureRollCall: new Map(),
    departureCrewRollCall: new Map(),
    boatWork: new Map(),
    seatWanted: new Map(),
    courseCrewCounts: new Map(),
    deliveryIssues: [],
    lastMinuteWindows: [],
    rollCallGaps: [],
    stagesByTrip: new Map(),
    crewClashState: {
      departures: [],
      clashes: new Map(),
      boatClashes: new Map(),
      crew: new Map(),
      divers: new Map(),
      outTripIds: [],
    },
    boardedAnywhere: new Map(),
    sharedWelcomeSeats: new Map(),
    helpRequests: [],
    handledHelp: [],
    rawStaff: [],
    credentialRows: [],
    diveIntents: new Map(),
    boatNames: new Map(),
    crewByTrip: new Map(),
    meetingWindows: new Map(),
    plannedSites: new Map(),
    boatsOut: { out: [], blocked: [] },
    opsAlerts: null,
    reviewsAwaiting: { count: 0, onlyId: null },
    unanswered: 0,
    openDateRequests: 0,
    shopUnits: {
      unitsConfirmedAt: null,
      currency: "usd",
      depthUnit: "feet",
      emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
      temperatureUnit: "fahrenheit",
      lostFoundEnabled: true,
      workOrdersEnabled: true,
    },
    overdueGear: [],
    dueBackGear: [],
    gearServiceDueRows: [],
    fitAdjustedReturns: [],
    boatSafety: { departures: [], errands: [] },
    workOrdersNeedingAttention: [],
    crewedAssignments: null,
    openOrders: new Map(),
    unfiledIncidentDrafts: [],
    crewAway: new Map(),
    boatSnags: [],
    ...overrides,
  };
}

export function rowsContext(
  wave: Partial<TodayWave> = {},
  overrides: Partial<TodayRowsContext> = {},
): TodayRowsContext {
  return {
    wave: quietWave(wave),
    inWindow: [],
    readinessByTrip: new Map(),
    todayTrips: [],
    todayLocal: "2026-07-21",
    shopSlug: "blue-mantis",
    timeZone: "America/New_York",
    locale: "en-US",
    t: staffTranslator("en-US"),
    now: NOW,
    diversPerDivemaster: 6,
    helpRequestsByTrip: new Map(),
    ...overrides,
  };
}

/** The rows on one boat that name this item for anyone ("emergency contact"), one per diver. */
export function rowsNaming(
  actions: readonly TodayAction[],
  tripId: string,
  item: string,
): TodayAction[] {
  return actions.filter(
    (action) => action.departure?.tripId === tripId && action.diver?.items.includes(item) === true,
  );
}
