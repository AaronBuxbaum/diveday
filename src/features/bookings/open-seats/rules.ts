import { calendarDateInTimezone, calendarDaysBetween } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * What the shop knows about seats that never sold (ADR 20260904-reef-all-the-way-down).
 * No crew field, rank or rate, so it can never become a leaderboard; facts, never advice. Codes and numbers; `closeout-labels.ts` composes the sentence.
 */
export type OpenSeatsDebrief = {
  /** `capacity - booked`, non-cancelled. Not the empty rail count: a no-show's release (ADR 20260911-the-confirm-tap-is-the-release) is a different failure, answered there; `sailed` sits beside it in `closeout.ts`. */
  openSeats: number;
  /** `0` is "the last one came in on the day"; null when nothing was ever booked. */
  lastBookingDaysOut: number | null;
  dealSent: boolean;
  /** Same title and shop, already behind this one. `samePrice` is a fact, never a recommendation. */
  comparable: { title: string; startsAt: Date; samePrice: boolean } | null;
};

export type OpenSeatsInput = {
  capacity: number;
  booked: number;
  startsAt: Date;
  timeZone: string;
  lastBookingAt: Date | null;
  dealSent: boolean;
  comparable: { title: string; startsAt: Date; samePrice: boolean } | null;
};

/** The one definition of "left with empty seats": the Details debrief and Reports both read it. */
export function unsoldSeats(
  input: Pick<OpenSeatsInput, "capacity" | "booked" | "startsAt">,
  now: Date = nowDate(),
): number {
  const open = input.capacity - input.booked;
  if (open <= 0) return 0;
  return hasSailed(input.startsAt, now) ? open : 0;
}

export type DepartureWithEmptySeats = {
  tripId: string;
  title: string;
  startsAt: Date;
  openSeats: number;
};

/** Emptiest first, then earliest. Counts only. */
export function departuresWithEmptySeats(
  departures: readonly (Pick<OpenSeatsInput, "capacity" | "booked" | "startsAt"> & {
    tripId: string;
    title: string;
  })[],
  now: Date = nowDate(),
): { departures: number; seats: number; list: DepartureWithEmptySeats[] } {
  const list = departures
    .map((departure) => ({
      tripId: departure.tripId,
      title: departure.title,
      startsAt: departure.startsAt,
      openSeats: unsoldSeats(departure, now),
    }))
    .filter((departure) => departure.openSeats > 0)
    .sort((a, b) => b.openSeats - a.openSeats || a.startsAt.getTime() - b.startsAt.getTime());
  return {
    departures: list.length,
    seats: list.reduce((sum, departure) => sum + departure.openSeats, 0),
    list,
  };
}

/** Null when the departure filled (the common case), never sailed, or every clause is absent. */
export function openSeatsDebrief(
  input: OpenSeatsInput,
  now: Date = nowDate(),
): OpenSeatsDebrief | null {
  const openSeats = unsoldSeats(input, now);
  if (openSeats === 0) return null;

  const lastBookingDaysOut = input.lastBookingAt
    ? Math.max(
        0,
        calendarDaysBetween(
          calendarDateInTimezone(input.lastBookingAt, input.timeZone),
          calendarDateInTimezone(input.startsAt, input.timeZone),
        ),
      )
    : null;
  const debrief: OpenSeatsDebrief = {
    openSeats,
    lastBookingDaysOut,
    dealSent: input.dealSent,
    comparable: input.comparable,
  };
  // A deal that went out needs no sentence; the absent one is what the shop can act on.
  const hasClause = lastBookingDaysOut !== null || !input.dealSent || input.comparable !== null;
  return hasClause ? debrief : null;
}
