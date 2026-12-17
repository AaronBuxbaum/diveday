import {
  listDateInterestsByIds,
  listOpenDateInterestsForDates,
} from "@/db/bookings/interest-dates";
import type { AppDb } from "@/db/client";
import { PAGE_SIZE } from "@/db/platform/paging";
import { offsetUpcomingTripsWithCounts } from "@/db/trips/trips";
import { readFormDraft } from "@/features/platform/form-drafts";
import { FLEXIBLE_WINDOW_DAYS } from "@/lib/bookings/date-requests";
import {
  type CalendarDate,
  calendarDateInTimezone,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { seatsOnSale } from "@/lib/trips/trips";

/** A page, not a season; the picker shows two days at a time (`departurePickerWindow`), so the pager appears only for a crowded window (ADR 20260803-one-pagination-model). */
const TRIP_PAGE_SIZE = PAGE_SIZE.list;

/** A phone call is about the next week or two; a season-long `<select>` is unusable with a handset at your ear. */
const CALL_DEPARTURE_LOOKAHEAD = 40;

function flexibleLookupDates(dates: readonly CalendarDate[]): CalendarDate[] {
  return [
    ...new Set(
      dates.flatMap((date) =>
        Array.from({ length: FLEXIBLE_WINDOW_DAYS * 2 + 1 }, (_unused, index) =>
          shiftCalendarDate(date, index - FLEXIBLE_WINDOW_DAYS),
        ),
      ),
    ),
  ];
}

/** New booking's picker in one call. Scoped to the shop so a `?request=` id cannot reach another tenant. A non-numeric `page` reads as page 1. */
export async function getNewBookingPage(
  db: AppDb,
  shop: { id: string; timezone: string },
  personId: string,
  input: { page: number; window: { start: Date; end: Date }; requestId?: string | null },
) {
  const [tripPage, callDraft, upcoming] = await Promise.all([
    offsetUpcomingTripsWithCounts(db, shop.id, {
      hasSpace: true,
      limit: TRIP_PAGE_SIZE,
      page: input.page,
      now: input.window.start,
      monthEnd: input.window.end,
    }),
    readFormDraft(db, shop.id, personId, "took_a_call"),
    offsetUpcomingTripsWithCounts(db, shop.id, { limit: CALL_DEPARTURE_LOOKAHEAD }),
  ]);
  const nextOpen =
    tripPage.trips.length === 0
      ? ((
          await offsetUpcomingTripsWithCounts(db, shop.id, {
            hasSpace: true,
            limit: 1,
            now: input.window.end,
          })
        ).trips[0] ?? null)
      : null;
  const tripDates = [
    ...new Set(tripPage.trips.map((trip) => calendarDateInTimezone(trip.startsAt, shop.timezone))),
  ];
  const [requestRows, relevantRows] = await Promise.all([
    input.requestId ? listDateInterestsByIds(db, shop.id, [input.requestId]) : [],
    listOpenDateInterestsForDates(db, shop.id, flexibleLookupDates(tripDates)),
  ]);
  return {
    tripPage,
    trips: tripPage.trips.map(seatsOnSale),
    callDraft,
    upcoming,
    nextOpen,
    tripDates,
    selectedRequest: requestRows[0] ?? null,
    relevantRows,
  };
}
