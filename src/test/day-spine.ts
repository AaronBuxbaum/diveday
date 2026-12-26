import type { DayStation, EveningClose, TodayAction } from "@/features/day/today";

type StationClose = EveningClose["stations"][number];

const STARTS_AT = new Date("2026-07-21T12:00:00Z");
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

export function aTodayAction(overrides: Partial<TodayAction> = {}): TodayAction {
  return {
    id: "action-1",
    kind: "waiver",
    urgency: "now",
    subject: "Priya Sharma",
    context: null,
    detail: "Waiver not signed.",
    actionLabel: "Send waiver",
    href: "/shop/reef-divers/trips/trip-1",
    dueAt: null,
    ...overrides,
  };
}

export function aDayStation(overrides: Partial<DayStation> = {}): DayStation {
  const startsAt = overrides.startsAt ?? STARTS_AT;
  return {
    tripId: "trip-1",
    title: "Two-Tank Reef",
    startsAt,
    endsAt: new Date(startsAt.getTime() + FOUR_HOURS_MS),
    siteName: null,
    courseTitle: null,
    boatName: null,
    priceCents: null,
    capacity: 12,
    sellableCapacity: 12,
    rehearsal: false,
    booked: 0,
    rosterSize: overrides.booked ?? 0,
    boarded: 0,
    blocked: 0,
    crew: [],
    crewAccountedFor: false,
    crewReason: "crew_none_assigned",
    crewNames: [],
    rows: [],
    ...overrides,
  };
}

export function aStationClose(overrides: Partial<StationClose> = {}): StationClose {
  const startsAt = overrides.startsAt ?? STARTS_AT;
  return {
    tripId: "trip-1",
    title: "Two-Tank Reef",
    startsAt,
    endsAt: new Date(startsAt.getTime() + FOUR_HOURS_MS),
    settled: true,
    status: "all_home",
    gapReason: null,
    diveNumber: 2,
    uncounted: 0,
    booked: 4,
    sailed: 4,
    back: 4,
    crewSailed: 1,
    crewAccountedFor: true,
    crewBack: 1,
    planChanges: [],
    recapSentAt: null,
    ended: true,
    ...overrides,
  };
}
