import { render } from "@testing-library/react";
import type { FirstBooking } from "@/features/bookings/first-booking";
import {
  assembleDaySpine,
  assembleEveningClose,
  type CloseoutDeparture,
  type CrewReading,
  type FactOfScale,
  type SpineDeparture,
  type TodayAction,
} from "@/features/day/today";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import type { DayLoadOut } from "@/lib/day/closeout-kinds";
import { DaySpine, type EveningReading, type SpineDraft } from "./DaySpine";

/**
 * **The day spine's fixtures**, shared by its four test files (stations, moments, rows and the
 * evening reading).
 */

export const NOW = new Date("2026-08-27T11:00:00Z");
export const hoursFromNow = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000);

export function action(overrides: Partial<TodayAction> = {}): TodayAction {
  return {
    id: "a",
    kind: "waiver",
    urgency: "now",
    subject: "Diver",
    context: null,
    detail: "…",
    actionLabel: "Open roster",
    href: "/shop/blue-mantis/trips/t1",
    dueAt: null,
    ...overrides,
  };
}

export function departure(overrides: Partial<SpineDeparture> = {}): SpineDeparture {
  return {
    tripId: "t1",
    title: "Two-Tank Reef",
    startsAt: hoursFromNow(2),
    endsAt: hoursFromNow(5),
    siteName: "Molasses Reef",
    courseTitle: null,
    boatName: "Mantis II",
    priceCents: 9500,
    capacity: 12,
    booked: 10,
    boarded: 0,
    blocked: 0,
    crew: [{ fullName: "Keiko Tanaka" }],
    crewAccountedFor: true,
    crewReason: null,
    rehearsal: false,
    ...overrides,
    sellableCapacity: overrides.sellableCapacity ?? overrides.capacity ?? 12,
  };
}

export const boat = (tripId: string, label = "Two-Tank Reef · 7:00 AM") => ({ tripId, label });

/**
 * One of the day's departures as the closing state sees it — the shape `assembleDayCloseout` hands
 * `assembleEveningClose`.
 */
export function closed(
  overrides: Partial<CloseoutDeparture> & { tripId: string },
): CloseoutDeparture {
  const booked = overrides.booked ?? 10;
  return {
    title: "Two-Tank Reef",
    startsAt: hoursFromNow(-6),
    endsAt: hoursFromNow(-3),
    booked,
    // Nobody was marked absent, so the boat carried its whole roster — a case
    // about a no-show sets `sailed` lower.
    sailed: booked,
    capacity: 12,
    plannedDives: 2,
    // Two crew, both counted back at the closing checkpoint — the shape a
    // settled departure has once the day's counting is done.
    crew: [{ rollCall: { state: "boarded" } }, { rollCall: { state: "boarded" } }],
    planChanges: [],
    status: "all_home",
    gapReason: null,
    diveNumber: 0,
    uncounted: 0,
    recapShoutout: null,
    recapSentAt: null,
    recapAutoSendPaused: false,
    recapAutoSendAt: null,
    recapFailed: false,
    ended: true,
    photos: [],
    crewPhotos: [],
    ...overrides,
  };
}

export function evening(
  departures: CloseoutDeparture[],
  overrides: Partial<Omit<EveningReading, "close">> = {},
  tomorrow: DayLoadOut | null = null,
): EveningReading {
  return {
    close: assembleEveningClose(departures, NOW, tomorrow),
    takings: null,
    headCountCloses: new Map(),
    recapEditors: new Map(),
    firstEver: false,
    ...overrides,
  };
}

export function renderSpine({
  departures = [departure()],
  actions = [],
  tomorrow = [],
  ...props
}: {
  departures?: SpineDeparture[];
  actions?: TodayAction[];
  tomorrow?: SpineDeparture[];
  showPaymentsRow?: boolean;
  drafts?: SpineDraft[];
  crewedTripIds?: string[];
  readerPersonId?: string;
  sessions?: React.ReactNode;
  firstRun?: React.ReactNode;
  firstBooking?: FirstBooking | null;
  factOfScale?: FactOfScale | null;
  crew?: CrewReading;
  evening?: EveningReading;
  blocked?: number;
  timeZone?: string;
} = {}) {
  const view = render(
    <StaffIntlProvider
      locale={DEFAULT_DIVER_LOCALE}
      timeZone="America/New_York"
      namespaces={["today", "shared.limits", "words"]}
    >
      <DaySpine
        context={{
          spine: assembleDaySpine({ departures, actions }, { departures: tomorrow, actions: [] }),
          shopSlug: "blue-mantis",
          mailShopName: "Blue Mantis",
          // The source locale: these tests read the English bundle.
          locale: DEFAULT_DIVER_LOCALE,
          timeZone: "America/New_York",
          currency: "usd",
          now: NOW,
          ...props,
        }}
      />
    </StaffIntlProvider>,
  );
  const rerender = (ui: React.ReactNode) =>
    view.rerender(
      <StaffIntlProvider
        locale={DEFAULT_DIVER_LOCALE}
        timeZone="America/New_York"
        namespaces={["today", "shared.limits", "words"]}
      >
        {ui}
      </StaffIntlProvider>,
    );
  return { ...view, rerender };
}

/** A crew's tap, at a fixed instant, for the stage-chip cases. */
export function stationStage(stage: "boarding" | "underway" | "surface" | "heading_in" | "home") {
  return {
    stage,
    siteName: "Molasses Reef",
    recordedAt: new Date("2026-07-21T11:20:00.000Z"),
    recordedByName: "Keiko Tanaka",
  };
}
