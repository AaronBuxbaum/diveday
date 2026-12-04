/**
 * Shared formatting helpers. Booking times, manifests, and waivers all
 * display dates to divers, so keep every user-facing date/time format here.
 */

import { minorToMajor } from "@/lib/money/money";
/**
 * Every `Intl.*Format` constructor here is called on essentially every render
 * (AGENTS.md requires locale-negotiated formatting for every date, time, and
 * money figure app-wide), and constructing one is meaningfully more expensive
 * than reusing an existing instance's `.format()`.
 *
 * The cache that fixes that now lives in `./intl-cache`, shared with the other
 * modules that were still paying the constructor on every call — see the
 * reasoning there.
 */
import { type CalendarDate, calendarDateToUtcMidnight } from "./calendar-date";
import { nowDate } from "./clock";
import { keepUnitsWhole } from "./date-parts";
import { cachedFormatter } from "./intl-cache";

/**
 * True for a real IANA timezone name — the only thing an app-wide "store UTC
 * + IANA timezone" invariant (AGENTS.md) can trust. `Intl.DateTimeFormat`
 * throws a `RangeError` for anything else, including a well-formed but
 * nonexistent zone like `"Etc/Nowhere"` (CR-014).
 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    cachedFormatter("dt", Intl.DateTimeFormat, undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Minor units to a localized currency string, e.g. 13000 usd → "$130.00",
 * 5000 jpy → "¥5,000".
 *
 * The divisor comes from the currency, not a literal 100 — a zero-decimal
 * currency stores whole major units, so dividing would show ¥50 for a ¥5,000
 * trip (`src/lib/money/money.ts`). The `currency` default is the shop-column default
 * rather than an assumption that money is dollars; callers with a shop row in
 * hand should always pass `shop.currency`.
 */
export function formatMoneyCents(cents: number, currency = "usd", locale = "en-US"): string {
  return cachedFormatter("num", Intl.NumberFormat, locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(minorToMajor(cents, currency));
}

/**
 * The same amount for a reader who is **scanning** rather than reconciling:
 * 9500 usd → "$95", 6250 usd → "$62.50", 5000 jpy → "¥5,000".
 *
 * Dive-shop prices are whole numbers almost always, so `formatMoneyCents`
 * renders the same two characters down every row of a list — twelve `.00`s in
 * one scroll of a shop's public schedule, which is exactly what principle 9's
 * cross-out test removes. The minor units are dropped **only when there are
 * none to lose**: an amount that is not a whole major unit formats identically
 * to `formatMoneyCents`, so a $62.50 half-day never reads "$62.5" or "$63".
 *
 * That conditional is the whole reason this is a second function rather than an
 * option on the first. Money being *reconciled* — an order's rows and total, a
 * refund, an invoice, the monthly report, the export — keeps
 * `formatMoneyCents`, because a column of figures only aligns on its decimal
 * point if every figure has one, and because an exact amount in a ledger should
 * look exact (principle 6).
 */
export function formatMoneyScanned(cents: number, currency = "usd", locale = "en-US"): string {
  const major = minorToMajor(cents, currency);
  return cachedFormatter("num", Intl.NumberFormat, locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    // Zero-decimal currencies need no help here: `minorToMajor` already made
    // ¥5000 the integer 5000, so this branch is taken and `Intl` renders the
    // yen it would have rendered anyway.
    ...(Number.isInteger(major) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  }).format(major);
}

/**
 * `timeZone` is **required** on every date/time formatter in this file, and
 * that is the whole point rather than an inconvenience.
 *
 * Timestamps are stored as UTC instants and rendered in the shop's own zone
 * (`shops.timezone`) — see docs/architecture/overview.md. When `timeZone` was
 * optional, omitting it did not fail: `Intl.DateTimeFormat` silently falls back
 * to the *host* zone, which in production and CI is **UTC**. A missed argument
 * therefore rendered a 7:30 AM Key Largo departure as "11:30 AM" — plausible
 * enough to ship, wrong enough to put a diver on the dock four hours late, and
 * invisible to every test running on a UTC box (which is all of them).
 *
 * Making the parameter required converts that silent mis-render into a compile
 * error, which is the only enforcement that scales: the invariant spans ~143
 * call sites across pages, emails, SMS, and the calendar feed, and no reviewer
 * reliably notices a third argument that isn't there. Callers with a shop row
 * in hand pass `shop.timezone`; a genuinely zone-free value (a date-only
 * calendar date, a wall-clock time of day) belongs in `src/lib/time/calendar-date.ts`
 * or `formatScheduleDayTime`, which format through a fixed UTC reference on
 * purpose — not here with the argument dropped.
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

/**
 * A date a reader may be seeing months after it happened — "Sep 4, 2026".
 *
 * The year is the fact that matters and the weekday is not: a consent stamp
 * beside a crew name answers *when did they agree*, and "Fri, Sep 4" leaves a
 * reader guessing which September. `formatShortDate` makes the opposite trade
 * for a departure a few days out, which is why this is a second formatter
 * rather than an option on that one.
 *
 * `timeZone` stays required for the reason stated above `formatShortDate`.
 */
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

/**
 * "7:30 AM", with U+00A0 before the day period so it never wraps away from the
 * time (`keepUnitsWhole`, src/lib/time/date-parts.ts). Every formatter here that
 * prints a time with its day period or zone, or a month with its day, joins
 * its parts the same way; `formatTimeZoneName` is a name, and stays words.
 */
export function formatTime(date: Date, locale = "en-US", timeZone: string): string {
  return keepUnitsWhole(
    cachedFormatter("dt", Intl.DateTimeFormat, locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).formatToParts(date),
  );
}

/**
 * "Sunday 10:20 AM" — a weekday and a time, no date, for an instant within
 * the next few days of the moment it is read: the fly-safe line on the recap
 * (`src/lib/safety/fly-safe.ts`), whose answer is never more than three days out.
 * The weekday is what a diver checks against their flight; a month and day
 * would be more to read for nothing more to know.
 */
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

/**
 * "Sun, Oct 26, 3:00 PM EDT" — a weekday, a date and a time that names its
 * zone, for an instant a diver plans against from far away and long before:
 * `/ready`'s planned fly-safe time, read while booking flights a week or more
 * ahead and often from another zone. `formatWeekdayTime` stays for the recap,
 * whose answer is never more than three days out (dive-domain review of layer
 * r5-3, FIX 5).
 */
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

/**
 * "Saturday" — the weekday alone, in the shop's zone.
 *
 * For a sentence whose subject is the *day of the week* rather than a date.
 */
export function formatWeekday(date: Date, locale = "en-US", timeZone: string): string {
  return cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    weekday: "long",
    timeZone,
  }).format(date);
}

/**
 * A timezone as a **name a person says out loud** — "Eastern Daylight Time",
 * not `America/New_York`.
 *
 * An IANA id is a database value, and design/principles.md §4 keeps that
 * vocabulary off the screen: a manifest that labels its column "Shop time:
 * America/New_York" is showing the reader our storage format. The long name is
 * what a captain already calls the zone, and it stays honest about the
 * invariant — the id still decides the instant, this only spells it.
 *
 * Read through the clock (`nowDate`) because the answer moves with DST: the
 * same zone is "Eastern Standard Time" in January. The e2e fleet freezes that
 * clock, so the rendered name is stable for visual regression.
 *
 * Falls back to the id when a runtime has no long name for the zone — a raw id
 * is worse than a name, and far better than an empty label.
 */
export function formatTimeZoneName(locale = "en-US", timeZone: string, now = nowDate()): string {
  const parts = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    timeZone,
    timeZoneName: "long",
  }).formatToParts(now);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}

/**
 * A timezone as its generic short name, "ET", for a list that states its zone
 * once in its header and leaves each row's time bare (visual review A15). The
 * generic name is true of every row whatever half of the year it was received
 * in: "EDT" read at today's instant mislabels a row from February, while each
 * row's clock time is already DST-correct for its own instant. A zone with no
 * generic abbreviation reads as its region ("hora de Nueva York"); falls back
 * to the id when the runtime has neither.
 */
export function formatTimeZoneGeneric(locale = "en-US", timeZone: string): string {
  const parts = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    timeZone,
    timeZoneName: "shortGeneric",
  }).formatToParts(nowDate());
  return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}

/**
 * A byte count as a human-readable size ("42.3 MB"), in the reader's locale.
 * Decimal units (1 MB = 1,000,000 bytes) because that is what every storage
 * console the number will be compared against reports.
 */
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
  const promoted = index > 0 && !reads(units[index], bytes) ? units[index - 1] : units[index];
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

/**
 * Operational timestamp with an explicit timezone — signed evidence, safety
 * events, and "last updated at".
 *
 * **To the minute, deliberately.** The public booking page's forecast note used
 * to build its own timestamp with a bare `toLocaleString`, and `Intl`'s default
 * field set for that includes **seconds** — so a diver deciding what to pack
 * read "Updated 8/22/2026, 10:33:06 AM EDT" (issue #799). A forecast is
 * accurate to hours and that timestamp claimed a second; letting machine
 * precision into a human sentence is what principle 4 is about.
 *
 * Which is the argument for one formatter rather than a per-surface field list:
 * a call site that picks its own fields is a call site that can pick wrong, and
 * nothing downstream would notice.
 */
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

/**
 * "7:30 AM – 11:00 AM EDT" — for operational surfaces (manage pages,
 * confirmations) where an unlabeled time is a trust failure. The public
 * schedule stays bare: local time is the honest default there.
 */
export function formatTimeRangeTz(
  start: Date,
  end: Date,
  locale = "en-US",
  timeZone: string,
): string {
  return `${formatTime(start, locale, timeZone)} – ${formatTimeTz(end, locale, timeZone)}`;
}

/**
 * "8:52 AM EDT" — a bare time that names its zone, for a page whose reader may
 * not be standing in it.
 *
 * The public schedule leaves its times bare on purpose: local time is the
 * honest default for somebody in the shop's own town. A message a diver
 * forwards is the case that argues the other way — whoever opens it may be
 * three zones away, deciding when to leave for the dock.
 */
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

/**
 * The pieces of a calendar-agenda date block — weekday cap, day numeral, month
 * cap — for surfaces that lay the date out as a block rather than a sentence
 * (the public schedule's day headers). Same options object as
 * `formatShortDate`, so the two share one cached formatter; `formatToParts`
 * hands each localized piece back separately so the layout, not string
 * splitting, decides where they sit.
 */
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
  const [year, month, day] = iso.split("-").map(Number);
  return Date.UTC(year, (month ?? 1) - 1, day ?? 1);
}

/** Whether two instants fall on the same calendar day in `timeZone`. */
export function isSameCalendarDay(a: Date, b: Date, timeZone: string): boolean {
  return calendarDayMs(a, timeZone) === calendarDayMs(b, timeZone);
}

/**
 * "today" / "tomorrow" / "in 3 days" (or the past-tense equivalents), from
 * the calendar day `date` falls on in `timeZone` relative to the calendar day
 * `now` falls on there — a raw millisecond difference would misreport a trip
 * departing at 6am tomorrow as "today" once the diver reads this the same
 * evening. `Intl.RelativeTimeFormat`'s `numeric: "auto"` picks the day-name
 * wording automatically per locale, so this never hard-codes English.
 */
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
 * "Today" / "Tomorrow" / "Yesterday" in the reader's language, capitalized to
 * open a line, when `date` falls within one calendar day of `now` in
 * `timeZone`; null further out, where a date says more than a day name would.
 *
 * Staff timestamps used to be dates only (fourth review, item 45): the Inbox
 * stamped this morning's WhatsApp "Oct 14, 7:00 AM EDT" and its seat
 * "Wednesday 1:30 PM" on that same Wednesday, and nobody could tell this
 * afternoon from next week. The diver side already said "Today" through
 * {@link formatRelativeDay}; this is the same reading, bounded.
 *
 * `lead: false` keeps the platform's own case for the middle of a sentence
 * ("Booked on Two-Tank Reef, today 1:30 PM").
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
 * The seven weekday names, Sunday first, in the given locale — "Sun", "Mon", …
 * or their equivalents in the reader's own language.
 *
 * Calendar data, not copy: `Intl` knows these for every locale the app
 * negotiates, so a `weekdayMon` key in each bundle would be seven strings per
 * language to maintain for something the platform hands over correct. The order
 * matches the weekday numbering of `src/lib/trips/recurrence.ts` (0 = Sunday), which
 * is `Date#getUTCDay`'s.
 *
 * Formatted from a fixed reference week (2024-01-07 is a Sunday) rather than
 * from the clock, so the labels are identical in every render — including a
 * frozen-clock e2e run. `timeZone: "UTC"` because a weekday *name* has no
 * instant in it; the reference dates are a calendar, not a moment.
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

/**
 * A month and a day with no year in them — "May 1", or whatever the reader's
 * locale makes of it. The shop's season start (ADR
 * 20260904-reef-all-the-way-down, Budget rule 3), which is an anniversary
 * rather than a date: the year is whichever one it last came round in.
 *
 * `timeZone: "UTC"` for the same reason `weekdayNames` says it — there is no
 * instant in "1 May". 2025 is the reference year because it is not a leap
 * year and the season's own constraint refuses 29 February, so no caller can
 * reach a day this reference cannot render.
 */
/**
 * The twelve month names, in order, for a picker that chooses a month rather
 * than a date — the shop's season start. Calendar data, not copy, for the same
 * reason `weekdayNames` is: `Intl` knows these in every locale the app
 * negotiates, and twelve keys per language would be twelve chances to get one
 * wrong.
 */
export function monthNames(locale = "en-US"): string[] {
  const format = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    month: "long",
    timeZone: "UTC",
  });
  return Array.from({ length: 12 }, (_, month) =>
    format.format(new Date(Date.UTC(2025, month, 1))),
  );
}

/**
 * The twelve months in their short form — the markers above the year's strip
 * of days (ADR 20260908-one-hand, decision 6, lever T), where the long names
 * would be wider than the four columns each one labels. Calendar data rather
 * than copy, for the reason {@link monthNames} states.
 */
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

/**
 * A span of calendar days as one phrase — "Aug 24 – 30, 2026", or whatever
 * the reader's locale collapses it to. The staff week board's title.
 *
 * Date-only on both ends, so `timeZone: "UTC"` is the honest answer rather
 * than a shortcut: a `CalendarDate` has no instant in it, and running it
 * through a shop's zone would only risk shifting the label off the week it
 * names. `formatRange` is what removes the repeated month and year, which is
 * the whole reason this is not two `formatCalendarDate` calls with a dash
 * between them (and the reason the dash is never a hard-coded string).
 */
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

/**
 * **A title's em dash stays with the word before it** — "Two-Tank Reef — Benwood
 * & Elbow" becomes "Two-Tank Reef\u00A0— Benwood & Elbow".
 *
 * Trip titles are free text a shop types, and they are "X — Y" throughout. A
 * balanced heading (`text-balance`) breaks at whichever space evens its lines,
 * and the space before the dash is often it: the thread's pages opened line
 * two with "— Benwood & Elbow". Binding the space
 * before the dash leaves the one after it free, so a line may end on the dash
 * and never begin with it. For a title rendered as a balanced heading; a title
 * in running text needs nothing.
 */
export function bindTitleDash(title: string): string {
  return title.replaceAll(" — ", "\u00A0— ");
}

/**
 * **A row's quiet line of facts, joined so it wraps only where a reader would**
 * — "Not scheduled · Advanced or higher · 1 day · 2 dives · $225".
 *
 * Three glues, all U+00A0, and nothing else touched:
 *
 * - **A number and the word beside it**: "2 dives", "Jul 21", "Version 3".
 *   It runs over the facts themselves, not only the joins, because most of the
 *   split units came from the shop's own `durationText` ("1 day · 2 dives"):
 *   six course rows broke "2 / dives" at 390.
 * - **Every separator to the word before it**, the shop's own " · " included,
 *   so no line starts with "·".
 * - **The last fact to the one before it**, so "$225" never sits alone on a
 *   line under a "·" that ended the one above (the course list at 1280).
 *
 * **And a numeric range is one number** — a word joiner (U+2060) after the en
 * dash of "1–2" or "4–8". The line may break after an en dash, and once the
 * glues above left a range's dash the only break inside a run, Chrome took it:
 * "1– / 2 days · 3 dives · $225" on the course list at 390, and "4– / 8
 * weeks" (K-246 review).
 *
 * Ordinary words keep their breaking spaces on purpose: a fact is free text a
 * shop typed, and a fact glued whole could run off a 390px row. A missing or
 * blank fact is dropped, not printed as an empty separator.
 *
 * Facts that are our own bounded copy and must stay whole ("6:1 divers per
 * divemaster", a phone number), or that carry their own ink, are rendered with
 * `FactLine` (src/components/ui/FactLine.tsx), which breaks only after a
 * separator and never glues the last fact on.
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

/**
 * Localized ordinal representation (e.g. 1st, 2nd, 3rd, 4th in English; 1.º, 2.º, 4.º in Spanish).
 */
export function formatOrdinal(count: number, locale = "en-US"): string {
  if (locale.startsWith("es")) {
    return `${count}.º`;
  }
  const suffixes: Record<string, string> = {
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

/**
 * A past month as a reader places it: "Mar" within the year `now` is in,
 * "Mar 2025" before it. For a line like "dived here before: Nadia Petrov
 * (Mar)", where the day is noise and last year's March is not this one.
 */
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

/**
 * "Mon, 11:30 AM" — a near deadline, for a line that already names its week
 * (a boat in the next two weeks needing divers by its call).
 */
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
