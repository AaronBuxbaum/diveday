import { can, isAmong, type Role } from "@/lib/accounts/authz";
import type { TodayActionKind } from "@/lib/day/today-kinds";
import { DEFAULT_SEND_WINDOW, isWithinSendWindow } from "@/lib/messages/send-window";
import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDateWeekday,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { calendarDateParts } from "@/lib/time/calendar-date-parts";
import { wallTimeToUtc } from "@/lib/time/zoned";

/**
 * The Monday email: a shop's week to its owner, as service mail
 * (H-20260724-channel-sends-booking-waiver). What goes in it, as codes and
 * numbers; an empty section list means no email that week.
 */

/** Monday, as `calendarDateWeekday` numbers it. */
const MONDAY = 1;

/**
 * The two weeks a digest is about, bounded by shop-local midnights. `weekOf`
 * (this Monday) keys `weekly_digest_sends.week_of`.
 */
export type DigestWeeks = {
  weekOf: CalendarDate;
  lastWeek: { from: CalendarDate; to: CalendarDate; startUtc: Date; endUtc: Date };
  thisWeek: { from: CalendarDate; to: CalendarDate; startUtc: Date; endUtc: Date };
};

function midnightUtc(date: CalendarDate, timeZone: string): Date {
  return wallTimeToUtc({ ...calendarDateParts(date), hour: 0, minute: 0 }, timeZone);
}

/** The Monday on or before `date`. */
export function mondayOnOrBefore(date: CalendarDate): CalendarDate {
  const weekday = calendarDateWeekday(date);
  // Sunday is 0, and it belongs to the week that started six days earlier.
  return shiftCalendarDate(date, -((weekday + 6) % 7));
}

export function digestWeeks(now: Date, timeZone: string): DigestWeeks {
  const weekOf = mondayOnOrBefore(calendarDateInTimezone(now, timeZone));
  const lastMonday = shiftCalendarDate(weekOf, -7);
  const nextMonday = shiftCalendarDate(weekOf, 7);
  return {
    weekOf,
    lastWeek: {
      from: lastMonday,
      to: shiftCalendarDate(weekOf, -1),
      startUtc: midnightUtc(lastMonday, timeZone),
      endUtc: midnightUtc(weekOf, timeZone),
    },
    thisWeek: {
      from: weekOf,
      to: shiftCalendarDate(nextMonday, -1),
      startUtc: midnightUtc(weekOf, timeZone),
      endUtc: midnightUtc(nextMonday, timeZone),
    },
  };
}

/**
 * Whether to send now: Monday on the shop's calendar inside `isWithinSendWindow`.
 * The claim row stops repeats; a missed Monday is skipped, not sent Tuesday.
 */
export function isWeeklyDigestDue(now: Date, timeZone: string): boolean {
  const today = calendarDateInTimezone(now, timeZone);
  return calendarDateWeekday(today) === MONDAY && isWithinSendWindow(now, timeZone);
}

/** Their own answer, else their role's default: on for an owner, off for everyone else. */
export function weeklyDigestWanted(choice: boolean | null, roles: readonly Role[]): boolean {
  return choice ?? isAmong(roles, "weeklyDigest");
}

/**
 * Today rows that are past due rather than coming up: work hanging off a
 * departure that has already left, or a kind whose own existence means a date
 * slipped. Everything else on Today is the coming week's work, which the
 * email's other sections already cover by count.
 */
const OVERDUE_BY_KIND: ReadonlySet<TodayActionKind> = new Set<TodayActionKind>([
  "gear_overdue",
  "owed_refund",
  "stuck_payment_operation",
  "failed_photo_deletion",
]);

export function overdueTodayActions(
  actions: readonly { kind: TodayActionKind; dueAt: Date | null }[],
  now: Date,
): number {
  return actions.filter(
    (action) =>
      OVERDUE_BY_KIND.has(action.kind) ||
      (action.dueAt !== null && action.dueAt.getTime() < now.getTime()),
  ).length;
}

/** Everything the email could say, as numbers. */
export type WeeklyDigestFacts = {
  lastWeek: {
    /** Bookings made during last week, whatever date they are for. */
    bookingsMade: number;
    /** Departures that sailed last week (cancelled ones excluded). */
    departures: number;
    seatsFilled: number;
    seats: number;
  };
  thisWeek: {
    departures: number;
    seatsFilled: number;
    seats: number;
    /** The week's emptiest boat no deal has gone out for; Reports grade only. */
    weakest: WeakestDeparture | null;
  };
  /** Divers on this week's boats still owing a waiver, and on how many boats. */
  waiversOutstanding: { divers: number; departures: number };
  reviews: { received: number; awaitingModeration: number };
  dateRequestsWaiting: number;
  overdueTodayItems: number;
  /** Last week's revenue, tips and open orders, Reports grade only (zero for staff). */
  money: {
    revenueCents: number;
    /** The same week a year before, or null until there was a departure then. */
    lastYearRevenueCents: number | null;
    tipsCents: number;
    /** What the shop is owed (`readOwed`). */
    owed: WeeklyDigestOwed;
    currency: string;
  };
  /** Units whose service clock is due, Reports grade only. */
  gearServiceDue: number;
  /** Open roll calls, uncrewed departures, last week's incidents; Reports grade only. */
  safety: WeeklyDigestSafety;
  /** Last week's emergency reads of a medical alert; Reports grade only. */
  emergencyReads: WeeklyDigestEmergencyReads;
};

/**
 * Every emergency read last week: the email is the deterrent that keeps the
 * emergency read exceptional, so `total` and `byReader` never hide volume; `listed`
 * holds the first {@link EMERGENCY_READS_LISTED}.
 */
export type WeeklyDigestEmergencyReads = {
  total: number;
  /** Most reads first. */
  byReader: readonly { reader: string | null; count: number }[];
  listed: readonly WeeklyDigestEmergencyRead[];
};

/** At most this many emergency reads are listed line by line; the rest are counted. */
export const EMERGENCY_READS_LISTED = 50;

/** At most this many readers get their own count: far more staff than a shop has. */
export const EMERGENCY_READERS_LISTED = 100;

/** No emergency read last week: the staff grade's, and a quiet week's. */
export const NO_EMERGENCY_READS: WeeklyDigestEmergencyReads = {
  total: 0,
  byReader: [],
  listed: [],
};

/** One emergency-read line; a blank name is `null` so one malformed line never stops the email. */
type WeeklyDigestEmergencyRead = {
  diver: string | null;
  departureTitle: string | null;
  departureStartsAt: Date;
  reader: string | null;
  at: Date;
};

/** A departure this week worth a last-minute deal. */
export type WeakestDeparture = {
  tripId: string;
  title: string;
  startsAt: Date;
  booked: number;
  capacity: number;
};

/** The boat to send a deal for: this week's least-booked under half, with no deal yet; earliest on a tie. */
export function weakestDeparture(
  trips: readonly {
    id: string;
    title: string;
    startsAt: Date;
    booked: number;
    capacity: number;
  }[],
  neverSentDeal: ReadonlySet<string>,
  now: Date,
): WeakestDeparture | null {
  let weakest: WeakestDeparture | null = null;
  for (const trip of trips) {
    if (trip.startsAt.getTime() <= now.getTime()) continue;
    if (trip.capacity <= 0 || trip.booked * 2 >= trip.capacity) continue;
    if (!neverSentDeal.has(trip.id)) continue;
    const share = trip.booked / trip.capacity;
    const best = weakest ? weakest.booked / weakest.capacity : Number.POSITIVE_INFINITY;
    if (
      share < best ||
      (weakest && share === best && trip.startsAt.getTime() < weakest.startsAt.getTime())
    ) {
      weakest = {
        tripId: trip.id,
        title: trip.title,
        startsAt: trip.startsAt,
        booked: trip.booked,
        capacity: trip.capacity,
      };
    }
  }
  return weakest;
}

type WeeklyDigestOwed = {
  orderCents: number;
  orderCount: number;
  seatCents: number;
  seatCount: number;
};

export type WeeklyDigestSafety = { openRollCalls: number; uncrewed: number; incidents: number };

export const NO_SAFETY: WeeklyDigestSafety = { openRollCalls: 0, uncrewed: 0, incidents: 0 };

/** The same week for a Reports reader (`can(…, "viewShopReports")`) and for everyone else. */
export type WeeklyDigestFactGrades = {
  reports: WeeklyDigestFacts;
  staff: WeeklyDigestFacts;
};

/** Which grade of the week this person may read, by their live roles. */
export function weeklyDigestGrade(roles: readonly Role[]): keyof WeeklyDigestFactGrades {
  return can(roles, "viewShopReports") ? "reports" : "staff";
}

/** The staff-grade money: nothing, so the money section is never built. */
export function noMoney(currency: string): WeeklyDigestFacts["money"] {
  return {
    revenueCents: 0,
    lastYearRevenueCents: null,
    tipsCents: 0,
    owed: { orderCents: 0, orderCount: 0, seatCents: 0, seatCount: 0 },
    currency,
  };
}

/** The staff-grade last week: nothing, so the Reports section is never built. */
export const NO_LAST_WEEK: WeeklyDigestFacts["lastWeek"] = {
  bookingsMade: 0,
  departures: 0,
  seatsFilled: 0,
  seats: 0,
};

export type WeeklyDigestSection =
  | {
      kind: "last_week";
      bookingsMade: number;
      departures: number;
      seatsFilled: number;
      seats: number;
    }
  | {
      kind: "money";
      revenueCents: number;
      lastYearRevenueCents: number | null;
      tipsCents: number;
      owed: WeeklyDigestOwed;
      currency: string;
    }
  | {
      kind: "this_week";
      departures: number;
      seatsFilled: number;
      seats: number;
      weakest: WeakestDeparture | null;
    }
  | { kind: "waivers"; divers: number; departures: number }
  | { kind: "reviews"; received: number; awaitingModeration: number }
  | { kind: "date_requests"; waiting: number }
  | { kind: "overdue"; count: number }
  | ({ kind: "safety" } & WeeklyDigestSafety)
  | {
      kind: "emergency_reads";
      total: number;
      byReader: { reader: string | null; count: number }[];
      reads: WeeklyDigestEmergencyRead[];
    }
  | { kind: "gear_service"; due: number };

export type WeeklyDigestSectionKind = WeeklyDigestSection["kind"];

/**
 * The sections with something to say, in reading order: what happened, what
 * is coming, then what is waiting on the owner. Empty means no email.
 */
export function weeklyDigestSections(facts: WeeklyDigestFacts): WeeklyDigestSection[] {
  const sections: WeeklyDigestSection[] = [];
  const { lastWeek, thisWeek, waiversOutstanding, reviews } = facts;
  if (lastWeek.bookingsMade > 0 || lastWeek.departures > 0) {
    sections.push({ kind: "last_week", ...lastWeek });
  }
  const { money } = facts;
  const owes = money.owed.orderCents > 0 || money.owed.seatCents > 0;
  if (money.revenueCents > 0 || money.tipsCents > 0 || owes) {
    sections.push({ kind: "money", ...money });
  }
  if (thisWeek.departures > 0) sections.push({ kind: "this_week", ...thisWeek });
  if (waiversOutstanding.divers > 0) sections.push({ kind: "waivers", ...waiversOutstanding });
  const { safety } = facts;
  if (safety.openRollCalls > 0 || safety.uncrewed > 0 || safety.incidents > 0) {
    sections.push({ kind: "safety", ...safety });
  }
  // Every emergency read of a medical alert last week, beside the safety line.
  const emergency = facts.emergencyReads;
  if (emergency.total > 0) {
    sections.push({
      kind: "emergency_reads",
      total: emergency.total,
      byReader: [...emergency.byReader],
      reads: [...emergency.listed],
    });
  }
  if (reviews.received > 0 || reviews.awaitingModeration > 0) {
    sections.push({ kind: "reviews", ...reviews });
  }
  if (facts.dateRequestsWaiting > 0) {
    sections.push({ kind: "date_requests", waiting: facts.dateRequestsWaiting });
  }
  if (facts.overdueTodayItems > 0) {
    sections.push({ kind: "overdue", count: facts.overdueTodayItems });
  }
  if (facts.gearServiceDue > 0) sections.push({ kind: "gear_service", due: facts.gearServiceDue });
  return sections;
}

/** Whole percent of seats filled, or null for a week with no seats to fill. */
export function seatFillPercent(seatsFilled: number, seats: number): number | null {
  if (seats <= 0) return null;
  return Math.round((seatsFilled / seats) * 100);
}

/**
 * Where each section's link lands in the staff app, as path segments under
 * `/shop/<slug>/` — joined through `shopPath` by whoever builds the URL.
 */
export const WEEKLY_DIGEST_SECTION_PATHS: Record<WeeklyDigestSectionKind, readonly string[]> = {
  last_week: ["reports"],
  money: ["orders"],
  this_week: ["schedule", "board"],
  waivers: [],
  reviews: ["reviews"],
  date_requests: ["requests"],
  overdue: [],
  safety: [],
  emergency_reads: ["divers"],
  gear_service: ["gear"],
};

/**
 * Sunday to Tuesday UTC at `:04`, so each shop's Monday 08:00 is reached
 * (`isWeeklyDigestDue`); the claim check stops repeats, and the route reads no
 * shop outside every zone's Monday (`weeklyDigestMayBeDueSomewhere`).
 */
export const WEEKLY_DIGEST_CRON_CRONTAB = "4 */3 * * 0-2";

/** How far ahead of UTC the earliest zone runs (Kiribati, +14:00), in minutes. */
const EARLIEST_ZONE_AHEAD_MINUTES = 14 * 60;
/** How far behind UTC the latest zone runs (Baker Island, −12:00), in minutes. */
const LATEST_ZONE_BEHIND_MINUTES = 12 * 60;
const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

/** Whether any zone could be in its Monday sending hours (Sunday 18:00 to Tuesday 08:00 UTC). */
export function weeklyDigestMayBeDueSomewhere(now: Date): boolean {
  const sinceMonday =
    ((now.getUTCDay() + 6) % 7) * MINUTES_PER_DAY + now.getUTCHours() * 60 + now.getUTCMinutes();
  const opens = DEFAULT_SEND_WINDOW.startHour * 60 - EARLIEST_ZONE_AHEAD_MINUTES;
  const closes = DEFAULT_SEND_WINDOW.endHour * 60 + LATEST_ZONE_BEHIND_MINUTES;
  // Sunday evening is the end of last week by the arithmetic above; it opens
  // this week's span, so read it as minutes before Monday.
  const position =
    sinceMonday >= MINUTES_PER_WEEK + opens ? sinceMonday - MINUTES_PER_WEEK : sinceMonday;
  return position >= opens && position < closes;
}
