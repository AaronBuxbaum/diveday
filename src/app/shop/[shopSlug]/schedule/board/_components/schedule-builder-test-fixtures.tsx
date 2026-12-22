import { cleanup } from "@testing-library/react";
import { vi } from "vitest";
import type { MovePreflight } from "@/features/bookings/move-preflight";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import type { BuilderMoreOptions, BuilderPriceInput } from "./ScheduleBuilder";
import type { BuilderWeek } from "./WeekBoard";

/**
 * **The schedule builder's fixtures**, shared by its four test files (the add panel, the
 * create form, the week board and the move preview), which were one 2,626-line file.
 */

export const words = staffTranslator(DEFAULT_DIVER_LOCALE);

/** The bounds the expanded half of the panel needs. */
export const MORE: BuilderMoreOptions = {
  weekdayNames: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  minDays: 1,
  maxDays: 7,
};

/** One departure as a spec writes it — the fields these fixtures have always set. */
export type FixtureTrip = {
  id: string;
  title: string;
  dateIso: string;
  startTime: string;
  timeRange: string;
  capacity: number;
  booked: number;
  courseTitle: string | null;
  diveSiteName: string | null;
  dayCount: number;
  crew: string[];
  priceCents: number | null;
  rollCallOpen: { diveNumber: number; uncounted: number } | null;
};

export function baseTrip(overrides: Partial<FixtureTrip> = {}): FixtureTrip {
  return {
    id: "trip-1",
    title: "Two-Tank Reef",
    dateIso: "2026-08-01",
    startTime: "08:30",
    timeRange: "8:30 AM – 12:30 PM",
    capacity: 12,
    booked: 3,
    courseTitle: null,
    diveSiteName: "Molasses Reef",
    dayCount: 1,
    crew: ["Dana Reyes"],
    priceCents: 8500,
    rollCallOpen: null,
    ...overrides,
  };
}

/** A day of fixture departures, in the shape these specs have always written them. */
export type FixtureDay = {
  dateIso: string;
  label: string;
  parts: { weekday: string; day: string; month: string };
  trips: FixtureTrip[];
  boatWarning?: string | null;
};

/** **The one board, built from a spec's own days.** */
export function weekFrom(days: FixtureDay[], overrides: Partial<BuilderWeek> = {}): BuilderWeek {
  const first = days[0]?.dateIso ?? "2026-08-01";
  return {
    ariaLabel: "The week",
    rangeLabel: "The week",
    previousHref: `/shop/blue-mantis/schedule/board?week=${first}`,
    nextHref: `/shop/blue-mantis/schedule/board?week=${first}`,
    thisWeekHref: null,
    allUnpriced: false,
    nextDeparture: null,
    seatTally: "",
    asked: [],
    askedCount: "0 days",
    days: days.map((day) => ({
      dateIso: day.dateIso,
      weekday: day.parts.weekday,
      dayNumber: day.parts.day,
      label: day.label,
      isToday: false,
      isPast: false,
      boatWarning: day.boatWarning ?? null,
      entries: day.trips.map((trip) => ({
        tripId: trip.id,
        dateIso: day.dateIso,
        startTime: trip.startTime,
        title: trip.title,
        time: trip.timeRange.split(" – ")[0] ?? trip.timeRange,
        meta: trip.diveSiteName ?? "",
        seats: { booked: trip.booked, capacity: trip.capacity },
        seatsLabel: `${trip.booked} of ${trip.capacity}`,
        crew: trip.crew,
        dayCount: trip.dayCount,
        status: "upcoming" as const,
        unpriced: trip.priceCents === null,
        rehearsal: false,
        rollCallOpen: trip.rollCallOpen,
        ref: `${trip.title}, ${day.label} ${trip.timeRange}`,
      })),
    })),
    spans: [],
    ...overrides,
  };
}

const noop = vi.fn();
export const actions = {
  add: noop,
  move: noop,
  duplicate: noop,
  remove: noop,
  draft: { save: async () => {}, discard: async () => {} },
};

/** Already resolved server-side from the shop's currency and the reader's locale. */
export const PRICE: BuilderPriceInput = { step: "0.01", max: 100_000, placeholder: "$0.00" };

/**
 * The board does not ship the catalogue with every render: the add panel asks for its two option
 * lists when it opens.
 */
export const loadOptions = vi.fn(async () => ({
  courses: [{ id: "course-1", title: "Open Water Diver", agency: "padi", priceLabel: null }],
  diveSites: [{ id: "site-1", title: "Molasses Reef" }],
}));

/** The move panel's impact preview. */
export const loadMovePreflight = vi.fn(
  async (
    _tripId: string,
    _target: { date: string; startTime: string } | null,
  ): Promise<MovePreflight | null> => ({ blocked: null, sections: [] }),
);

/** What every test file's `afterEach` puts back. */
export function resetScheduleBuilderFixtures() {
  cleanup();
  loadOptions.mockClear();
  loadMovePreflight.mockClear();
  loadMovePreflight.mockImplementation(async () => ({ blocked: null, sections: [] }));
}
