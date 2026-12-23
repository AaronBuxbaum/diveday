/** Shared formatting helpers: every user-facing date/time format lives here. */

import { minorToMajor } from "@/lib/money/money";
/** `Intl.*Format` instances are cached in `./intl-cache`: constructing one per render is expensive. */
import { type CalendarDate, calendarDateToUtcMidnight } from "./calendar-date";
import { calendarDateParts } from "./calendar-date-parts";
import { nowDate } from "./clock";
import { keepUnitsWhole } from "./date-parts";
import { cachedFormatter } from "./intl-cache";

/** True for a real IANA zone name; `Intl.DateTimeFormat` throws for anything else, even `"Etc/Nowhere"`. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    cachedFormatter("dt", Intl.DateTimeFormat, undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Minor units to a localized currency string (13000 usd → "$130.00", 5000 jpy → "¥5,000"); the divisor
 * comes from the currency (`src/lib/money/money.ts`). Callers with a shop pass `shop.currency`.
 */
export function formatMoneyCents(cents: number, currency = "usd", locale = "en-US"): string {
  return cachedFormatter("num", Intl.NumberFormat, locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(minorToMajor(cents, currency));
}

/**
 * The same amount for scanning: minor units dropped only when there are none (9500 usd → "$95",
 * 6250 → "$62.50"). Reconciled money (orders, refunds, reports) keeps `formatMoneyCents` so columns align.
 */
export function formatMoneyScanned(cents: number, currency = "usd", locale = "en-US"): string {
  const major = minorToMajor(cents, currency);
  return cachedFormatter("num", Intl.NumberFormat, locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    // Zero-decimal currencies are already integers here.
    ...(Number.isInteger(major) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  }).format(major);
}

/**
 * `timeZone` is required on every formatter here: `Intl` silently falls back to the host zone (UTC in
 * production and CI), which rendered a 7:30 AM Key Largo departure as "11:30 AM". Pass `shop.timezone`;
 * zone-free values belong in `src/lib/time/calendar-date.ts` or `formatScheduleDayTime`.
 */
export function formatShortDate(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone,
    }).formatToParts(date),
  );
}

/** A date read months later, "Sep 4, 2026": the year matters, the weekday does not. `timeZone` required as above. */
export function formatDateWithYear(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone,
    }).formatToParts(date),
  );
}

/** "7:30 AM", with U+00A0 before the day period (`keepUnitsWhole`), as every time/zone/month join here. */
export function formatTime(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).formatToParts(date),
  );
}

/** "Sunday 10:20 AM", for an instant within a few days (the recap's fly-safe line). */
export function formatWeekdayTime(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).formatToParts(date),
  );
}

/** "Sun, Oct 26, 3:00 PM EDT", for an instant planned from afar and long before (`/ready`'s fly-safe time). */
export function formatPlannedDateTimeTz(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      timeZone,
    }).formatToParts(date),
  );
}

/** "Saturday": the weekday alone, in the shop's zone. */
export function formatWeekday(date: Date, locale = "en-US", timeZone: string): string {
  return cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    weekday: "long",
    timeZone,
  }).format(date);
}

/**
 * A timezone as a spoken name ("Eastern Daylight Time"), never the IANA id. Read through the clock
 * because DST changes it (frozen in e2e). Falls back to the id when the runtime has no long name.
 */
export function formatTimeZoneName(locale = "en-US", timeZone: string, now = nowDate()): string {
  const parts = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    timeZone,
    timeZoneName: "long",
  }).formatToParts(now);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}

/** A zone's generic short name ("ET") for a list header: true across DST, unlike "EDT". Falls back to region, then id. */
export function formatTimeZoneGeneric(locale = "en-US", timeZone: string): string {
  const parts = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    timeZone,
    timeZoneName: "shortGeneric",
  }).formatToParts(nowDate());
  return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}

/** A byte count as "42.3 MB", decimal units like every storage console. */
export function formatByteSize(bytes: number, locale = "en-US"): string {
  const units = [
    { unit: "gigabyte", threshold: 1e9 },
    { unit: "megabyte", threshold: 1e6 },
    { unit: "kilobyte", threshold: 1e3 },
  ] as const;
  const digitsFor = (value: number) => (value >= 100 ? 0 : 1);
  // Rounded first: 999,950 bytes is "1,000 kB" once printed to one decimal, which
  // is a megabyte said in the wrong unit.
  const reads = (candidate: (typeof units)[number], at: number) =>
    at >= candidate.threshold &&
    (candidate.unit === "gigabyte" ||
      Number((at / candidate.threshold).toFixed(digitsFor(at / candidate.threshold))) < 1000);
  const index = units.findIndex((candidate) => bytes >= candidate.threshold);
  const reached = units[index];
  const promoted = index > 0 && reached && !reads(reached, bytes) ? units[index - 1] : reached;
  const match = promoted;
  const unit = match?.unit ?? "byte";
  const value = match ? bytes / match.threshold : bytes;
  return cachedFormatter("num", Intl.NumberFormat, locale, {
    style: "unit",
    unit,
    unitDisplay: "short",
    maximumFractionDigits: digitsFor(value),
  }).format(value);
}

/** Operational timestamp with an explicit zone, to the minute: one formatter so no surface shows seconds. */
export function formatDateTimeTz(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      timeZone,
    }).formatToParts(date),
  );
}

/** An incident record preserves the observed order of moments within one minute. */
export function formatEvidenceDateTimeTz(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
      timeZoneName: "short",
      timeZone,
    }).formatToParts(date),
  );
}

/** "7:30 AM – 11:00 AM" — en dash, no repeated day. */
export function formatTimeRange(
  start: Date,
  end: Date,
  locale = "en-US",
  timeZone: string,
): string {
  return `${formatTime(start, locale, timeZone)} – ${formatTime(end, locale, timeZone)}`;
}

/** "7:30 AM – 11:00 AM EDT", for operational surfaces; the public schedule stays bare. */
export function formatTimeRangeTz(
  start: Date,
  end: Date,
  locale = "en-US",
  timeZone: string,
): string {
  return `${formatTime(start, locale, timeZone)} – ${formatTimeTz(end, locale, timeZone)}`;
}

/** "8:52 AM EDT", for a message whose reader may be in another zone. */
export function formatTimeTz(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      timeZone,
    }).formatToParts(date),
  );
}

/** The pieces of an agenda date block (weekday, day, month), sharing `formatShortDate`'s cached formatter. */
export function formatDayParts(
  date: Date,
  locale = "en-US",
  timeZone: string,
): { weekday: string; day: string; month: string } {
  const parts = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return { weekday: pick("weekday"), day: pick("day"), month: pick("month") };
}

/** The calendar day a date falls on in a given timezone, as a UTC-midnight instant — for day-granularity diffs, never for display. */
function calendarDayMs(date: Date, timeZone: string): number {
  const iso = cachedFormatter("dt", Intl.DateTimeFormat, "en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const { year, month, day } = calendarDateParts(iso);
  return Date.UTC(year, month - 1, day);
}

/** Whether two instants fall on the same calendar day in `timeZone`. */
export function isSameCalendarDay(a: Date, b: Date, timeZone: string): boolean {
  return calendarDayMs(a, timeZone) === calendarDayMs(b, timeZone);
}

/** "today" / "tomorrow" / "in 3 days" by calendar day in `timeZone`, via `Intl.RelativeTimeFormat`. */
export function formatRelativeDay(
  date: Date,
  now: Date,
  locale = "en-US",
  timeZone: string,
): string {
  const diffDays = Math.round(
    (calendarDayMs(date, timeZone) - calendarDayMs(now, timeZone)) / 86_400_000,
  );
  return cachedFormatter("rel", Intl.RelativeTimeFormat, locale, { numeric: "auto" }).format(
    diffDays,
    "day",
  );
}

/**
 * "Today" / "Tomorrow" / "Yesterday" within one calendar day of `now`, else null; capitalized unless
 * `lead: false` for mid-sentence use.
 */
export function formatNearDay(
  date: Date,
  now: Date,
  locale = "en-US",
  timeZone: string,
  { lead = true }: { lead?: boolean } = {},
): string | null {
  const diffDays = Math.round(
    (calendarDayMs(date, timeZone) - calendarDayMs(now, timeZone)) / 86_400_000,
  );
  if (Math.abs(diffDays) > 1) return null;
  const word = formatRelativeDay(date, now, locale, timeZone);
  return lead ? word.charAt(0).toLocaleUpperCase(locale) + word.slice(1) : word;
}

/**
 * The weekday names, Sunday first (as `src/lib/trips/recurrence.ts`), from `Intl`. Formatted from a
 * fixed reference week in UTC, so labels are stable even under a frozen clock.
 */
export function weekdayNames(
  locale = "en-US",
  width: "long" | "short" | "narrow" = "short",
): string[] {
  const format = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    weekday: width,
    timeZone: "UTC",
  });
  return Array.from({ length: 7 }, (_, day) => format.format(new Date(Date.UTC(2024, 0, 7 + day))));
}

/** A month and day with no year, for the season start (ADR 20260904-reef-all-the-way-down); 2025 has no 29 February. */
/** The twelve month names for a month picker, from `Intl`. */
export function monthNames(locale = "en-US"): string[] {
  const format = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    month: "long",
    timeZone: "UTC",
  });
  return Array.from({ length: 12 }, (_, month) =>
    format.format(new Date(Date.UTC(2025, month, 1))),
  );
}

/** Short month names for the year strip. */
export function shortMonthNames(locale = "en-US"): string[] {
  const format = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    month: "short",
    timeZone: "UTC",
  });
  return Array.from({ length: 12 }, (_, month) =>
    format.format(new Date(Date.UTC(2025, month, 1))),
  );
}

export function formatMonthDay(month: number, day: number, locale = "en-US"): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    }).formatToParts(new Date(Date.UTC(2025, month - 1, day))),
  );
}

/** A span of calendar days as one phrase via `formatRange`, in UTC since a `CalendarDate` has no instant. */
export function formatCalendarDateRange(
  from: CalendarDate,
  to: CalendarDate,
  locale = "en-US",
): string {
  // Each end whole ("Aug 24"), the dash between them still a place to break.
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).formatRangeToParts(calendarDateToUtcMidnight(from), calendarDateToUtcMidnight(to)),
  );
}

/** Binds the space before a title's em dash, so a balanced heading never starts a line with "—". */
export function bindTitleDash(title: string): string {
  return title.replaceAll(" — ", "\u00A0— ");
}

/**
 * A row's quiet line of facts, glued with U+00A0 so it wraps only where a reader would: a number to its
 * word, each separator to the word before, the last fact to the one before; a word joiner after a range's
 * en dash. Words keep breaking spaces; blank facts drop. Bounded copy uses `FactLine` instead.
 */
export function joinFacts(facts: readonly (string | null | undefined | false)[]): string {
  const kept = facts
    .map((fact) => (fact ? fact.trim() : ""))
    .filter((fact) => fact.length > 0)
    .map((fact) =>
      fact
        .replace(/(\d)\s+(?=\S)/g, "$1\u00A0")
        .replace(/([^\s·])\s+(?=\d)/g, "$1\u00A0")
        .replace(/\s+·(?=\s)/g, "\u00A0·")
        .replace(/(\d)–(?=\d)/g, "$1–\u2060"),
    );
  return kept
    .map((fact, index) => {
      if (index === 0) return fact;
      return `${index === kept.length - 1 ? "\u00A0·\u00A0" : "\u00A0· "}${fact}`;
    })
    .join("");
}

/** Localized ordinal (1st, 2nd; 1.º in Spanish). */
export function formatOrdinal(count: number, locale = "en-US"): string {
  if (locale.startsWith("es")) {
    return `${count}.º`;
  }
  const suffixes: Partial<Record<Intl.LDMLPluralRule, string>> = {
    one: "st",
    two: "nd",
    few: "rd",
    other: "th",
  };
  const rule = cachedFormatter("ordinal", Intl.PluralRules, locale, { type: "ordinal" }).select(
    count,
  );
  const suffix = suffixes[rule] ?? "th";
  return `${count}${suffix}`;
}

/** A past month as a reader places it: "Mar" this year, "Mar 2025" before. */
export function formatPastMonth(date: Date, locale = "en-US", timeZone: string, now: Date): string {
  const year = (d: Date) =>
    cachedFormatter("dt", Intl.DateTimeFormat, locale, { year: "numeric", timeZone }).format(d);
  const sameYear = year(date) === year(now);
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      month: "short",
      ...(sameYear ? {} : { year: "numeric" }),
      timeZone,
    }).formatToParts(date),
  );
}

/** "Mon, 11:30 AM": a near deadline in a line that already names its week. */
export function formatWeekdayShortTime(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).formatToParts(date),
  );
}
