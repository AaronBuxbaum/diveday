import { and, asc, countDistinct, eq, gte, lt } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, trips } from "@/db/schema";
import {
  liveBookingJoin,
  liveTrip,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "@/db/trips/trips";
import { shiftWeek, weekDates, weekStartOf } from "@/lib/crew-and-boats/week-board";
import { sellableSeats } from "@/lib/safety/boat-safety";
import { isoDate, type MonthRef } from "@/lib/time/calendar";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { shopMonthBounds } from "@/lib/time/zoned";
import { hasReturned } from "@/lib/trips/trips";

/**
 * **The schedule's month**: every live, scheduled departure leaving in the shop's month, on the
 * shop's day it leaves, with seats sold against the seats it can sell. A departure still to come
 * counts the ceiling the booking gate enforces; one back home counts the seats it was put up
 * with, as the week board does. A multi-day course sits on the day it starts.
 */
export async function getScheduleMonth(
  db: AppDb,
  shop: { id: string; timezone: string },
  input: { month: MonthRef; now: Date },
): Promise<{ weeks: MonthDay[][]; seats: { booked: number; capacity: number } }> {
  const { from, to } = shopMonthBounds(input.month, shop.timezone);
  const rows = await db
    .select({
      trip: {
        id: trips.id,
        title: trips.title,
        startsAt: trips.startsAt,
        endsAt: trips.endsAt,
        capacity: trips.capacity,
      },
      certifiedPassengers: tripBoatCertifiedPassengers(),
      boatCapacity: tripBoatCapacity(),
      assignedCrewCount: tripAssignedCrewCount(),
      booked: countDistinct(bookings.id),
    })
    .from(trips)
    .leftJoin(bookings, liveBookingJoin)
    .where(
      and(
        liveTrip(),
        eq(trips.shopId, shop.id),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, from),
        lt(trips.startsAt, to),
      ),
    )
    .groupBy(trips.id)
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const weeks = scheduleMonthWeeks(
    input.month,
    rows.map(({ trip, booked, certifiedPassengers, boatCapacity, assignedCrewCount }) => ({
      tripId: trip.id,
      title: trip.title,
      startsAt: trip.startsAt,
      day: calendarDateInTimezone(trip.startsAt, shop.timezone),
      booked: Number(booked),
      capacity: hasReturned(trip.endsAt, input.now)
        ? trip.capacity
        : sellableSeats(trip.capacity, certifiedPassengers, boatCapacity, assignedCrewCount),
    })),
  );
  return { weeks, seats: monthSeats(weeks) };
}

/** One departure as the month draws it: on the shop's day it leaves. */
export type MonthDeparture = {
  tripId: string;
  title: string;
  startsAt: Date;
  day: CalendarDate;
  booked: number;
  capacity: number;
};

/** One square of the month: a day, its departures in time order, and their seats. */
export type MonthDay = {
  day: CalendarDate;
  /** A day of the week before the 1st or after the last, drawn to square the grid. */
  outside: boolean;
  departures: MonthDeparture[];
  booked: number;
  capacity: number;
};

/**
 * **The month as Monday-first weeks**, the week board's own week, so a row of the month is a
 * week the Trips view opens. Every day exists whether or not anything sails: an empty day is
 * what a season planner is looking for. The days around the month are drawn but stay empty.
 */
export function scheduleMonthWeeks(
  month: MonthRef,
  departures: readonly MonthDeparture[],
): MonthDay[][] {
  const first = isoDate(month.year, month.month, 1);
  const daysInMonth = new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
  const last = isoDate(month.year, month.month, daysInMonth);
  const byDay = new Map<CalendarDate, MonthDeparture[]>();
  for (const departure of departures) {
    const list = byDay.get(departure.day) ?? [];
    list.push(departure);
    byDay.set(departure.day, list);
  }
  const weeks: MonthDay[][] = [];
  for (let start = weekStartOf(first); start <= last; start = shiftWeek(start, 1)) {
    weeks.push(
      weekDates(start).map((day) => {
        const outside = day < first || day > last;
        const list = outside
          ? []
          : [...(byDay.get(day) ?? [])].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
        return {
          day,
          outside,
          departures: list,
          booked: list.reduce((sum, departure) => sum + departure.booked, 0),
          capacity: list.reduce((sum, departure) => sum + departure.capacity, 0),
        };
      }),
    );
  }
  return weeks;
}

/** The month's seats: every departure in it, sailed ones included, as the week's line counts. */
export function monthSeats(weeks: readonly MonthDay[][]): { booked: number; capacity: number } {
  const days = weeks.flat().filter((day) => !day.outside);
  return {
    booked: days.reduce((sum, day) => sum + day.booked, 0),
    capacity: days.reduce((sum, day) => sum + day.capacity, 0),
  };
}
