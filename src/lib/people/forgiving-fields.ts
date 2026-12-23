import { currencyFractionDigits, majorToMinor, maxPriceMajor } from "@/lib/money/money";
import { isOneOf } from "@/lib/platform/is-one-of";
import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDateWeekday,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";
import { calendarDateParts } from "@/lib/time/calendar-date-parts";
import { formatMoneyScanned, weekdayNames } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { CALLING_CODES, isE164 } from "./phone";

/**
 * "Type it any way" (ADR 20260906-before-you-ask): each reader answers the
 * canonical value and its label, or `null`, leaving the text as typed for the
 * server to refuse; never a silent guess. The never-list
 * (`NEVER_FORGIVING_FIELD_NAMES`) is typed exactly: a helpful guess there is a
 * wrong number on a safety document.
 */
export type TypedReading<T extends string = string> = {
  /** What the form submits. */
  canonical: T;
  /** What the field shows once the reading is taken. */
  label: string;
};

/** Field names never wired to a forgiving reader, held by the Biome rule `forgivingNeverList`. */
export const NEVER_FORGIVING_FIELD_NAMES = [
  "cardNumber",
  "certificationNumber",
  "certificationLevel",
  "certificationAgency",
  "agency",
  "level",
  "headCount",
  "seats",
  "capacity",
  "tankPressure",
  "o2Percent",
  "nitroxMix",
  "maxDepth",
  "maximumDepth",
  "emergencyContactName",
  // The number the crew dials from the manifest; stored trimmed and unnormalized
  // (`src/db/people/person-phone.ts`).
  "emergencyContactPhone",
] as const;

export const NEVER_FORGIVING_PREFIXES = ["medical", "questionnaire"] as const;

/**
 * Whether a form field name is on the never-list (exact, or a medical prefix).
 * The never-list's own predicate; the Biome rule `forgivingNeverList`
 * spells the same list, and its test checks the two agree.
 */
export function isNeverForgivingFieldName(name: string): boolean {
  if (isOneOf(NEVER_FORGIVING_FIELD_NAMES, name)) return true;
  const lower = name.toLowerCase();
  return NEVER_FORGIVING_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

// ---------------------------------------------------------------------------
// Time of day

const TIME_RE = /^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(?:([ap])\.?\s*m?\.?)?$/i;

/**
 * "7" is 7:00 AM, "1p" and "13" and "1:00 pm" are 1:00 PM, "7.30" is 7:30 AM.
 * A bare hour under twelve with no meridiem is morning, because that is what
 * the desk means on a dive boat; "12" is noon. The canonical form is the
 * `HH:MM` a `<input type="time">` would have submitted, so the server sees no
 * difference between the two.
 */
export function readTypedTime(raw: string, locale = "en-US"): TypedReading | null {
  const match = TIME_RE.exec(raw.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3]?.toLowerCase();
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "p" && hour !== 12) hour += 12;
    if (meridiem === "a" && hour === 12) hour = 0;
  } else if (hour > 23) {
    return null;
  }
  const canonical = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { canonical, label: formatWallTime(canonical, locale) };
}

/** A `HH:MM` time's label, with `Intl`'s plain space: a field value is edited and copied, never wrapped. */
export function formatWallTime(canonical: string, locale = "en-US"): string {
  const [hour, minute] = canonical.split(":").map(Number);
  return cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2000, 0, 1, hour, minute)));
}

// ---------------------------------------------------------------------------
// Calendar date

function shiftDate(date: CalendarDate, days: number): CalendarDate {
  const { year, month, day } = calendarDateParts(date);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return calendarDateInTimezone(shifted, "UTC");
}

/**
 * The weekday names a locale uses, long and short, lower-cased and stripped of
 * the trailing period some locales print ("sáb." in Spanish).
 */
function weekdayLookup(locale: string): Array<{ day: number; names: string[] }> {
  const long = weekdayNames(locale, "short");
  const full = Array.from({ length: 7 }, (_, day) =>
    cachedFormatter("dt", Intl.DateTimeFormat, locale, { weekday: "long", timeZone: "UTC" }).format(
      new Date(Date.UTC(2024, 0, 7 + day)),
    ),
  );
  return long.map((short, day) => ({
    day,
    names: [short, full[day] ?? short].map((name) => name.toLowerCase().replace(/\.$/, "")),
  }));
}

function monthFirst(locale: string): boolean {
  const parts = cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    month: "numeric",
    day: "numeric",
    timeZone: "UTC",
  }).formatToParts(new Date(Date.UTC(2024, 0, 15)));
  const monthIndex = parts.findIndex((part) => part.type === "month");
  const dayIndex = parts.findIndex((part) => part.type === "day");
  return monthIndex < dayIndex;
}

/**
 * "sat" is the next Saturday (never today, and never a day already gone),
 * "9/12" is the next 12 September in a month-first locale and the next 9
 * December in a day-first one, and an ISO date passes as it is. The weekday
 * match takes any prefix of three letters or more, in the reader's language,
 * so "sáb" lands for a shop in Cozumel.
 */
export function readTypedDate(
  raw: string,
  today: CalendarDate,
  locale = "en-US",
): TypedReading<CalendarDate> | null {
  const text = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!text) return null;
  if (isValidCalendarDate(text)) return { canonical: text, label: formatTypedDate(text, locale) };
  const todayWeekday = calendarDateWeekday(today);
  if (/^\p{L}{3,}$/u.test(text)) {
    for (const { day, names } of weekdayLookup(locale)) {
      if (names.some((name) => name.startsWith(text))) {
        const ahead = (day - todayWeekday + 7) % 7 || 7;
        const date = shiftDate(today, ahead);
        return { canonical: date, label: formatTypedDate(date, locale) };
      }
    }
    return null;
  }
  const numeric = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/.exec(text);
  if (!numeric) return null;
  const first = Number(numeric[1]);
  const second = Number(numeric[2]);
  const [month, day] = monthFirst(locale) ? [first, second] : [second, first];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const todayYear = Number(today.slice(0, 4));
  const year = numeric[3]
    ? numeric[3].length === 2
      ? 2000 + Number(numeric[3])
      : Number(numeric[3])
    : todayYear;
  const candidate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (!isValidCalendarDate(candidate)) return null;
  // A month-and-day with no year means the next time it comes round.
  const date = !numeric[3] && candidate < today ? shiftYear(candidate) : candidate;
  return isValidCalendarDate(date)
    ? { canonical: date, label: formatTypedDate(date, locale) }
    : null;
}

function shiftYear(date: CalendarDate): string {
  return `${Number(date.slice(0, 4)) + 1}${date.slice(4)}`;
}

/** "Sat, Aug 29" — the weekday always beside the date, because that is the word the desk thinks in. */
export function formatTypedDate(date: CalendarDate, locale = "en-US"): string {
  const { year, month, day } = calendarDateParts(date);
  return cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

// ---------------------------------------------------------------------------
// Phone

function groupNorthAmerican(national: string): string {
  return `${national.slice(0, 3)} ${national.slice(3, 6)} ${national.slice(6)}`;
}

/**
 * Only North American numbers are grouped; elsewhere the national part is one
 * unbroken run. Unbroken is never wrong; a guessed grouping is wrong quietly on
 * a number read aloud down a phone line.
 */
function groupNational(callingCode: string, national: string): string {
  return callingCode === "1" ? `+1 ${groupNorthAmerican(national)}` : `+${callingCode} ${national}`;
}

/**
 * Ten digits in a Florida shop is a US number; a leading + is taken as written;
 * under seven digits is left as typed. The stored form is `toE164` (`phone.ts`).
 */
export function readTypedPhone(
  raw: string,
  country: string | null | undefined,
): TypedReading | null {
  const text = raw.trim();
  if (!text) return null;
  const international = text.startsWith("+") || text.startsWith("00");
  const digits = text.replace(/\D/g, "").replace(/^00/, "");
  if (digits.length < 7 || digits.length > 15) return null;
  const home = CALLING_CODES[(country ?? "").toUpperCase()];
  if (international) {
    if (digits.startsWith("1") && digits.length === 11) {
      return reading(groupNational("1", digits.slice(1)));
    }
    // The longest calling code we know that prefixes the digits, else the
    // first two digits — enough to keep the country in front of the rest.
    const code =
      Object.values(CALLING_CODES)
        .filter((candidate) => digits.startsWith(candidate))
        .sort((a, b) => b.length - a.length)[0] ?? digits.slice(0, 2);
    return reading(groupNational(code, digits.slice(code.length)));
  }
  if (!home) return null;
  if (home === "1") {
    const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
    if (national.length !== 10) return null;
    return reading(groupNational("1", national));
  }
  const national = digits.startsWith("0") ? digits.slice(1) : digits;
  return reading(groupNational(home, national));
}

/**
 * The stored number, grouped for the screen. Only an E.164 value is grouped;
 * anything else (an extension, a note) shows as stored, because a staffer dials
 * what they see. The `tel:` href is the same either way.
 */
export function displayStoredPhone(stored: string | null | undefined): string {
  const text = stored?.trim();
  if (!text) return "";
  if (!isE164(text)) return text;
  return readTypedPhone(text, null)?.label ?? text;
}

/** A number's characters, with an extension after it: what may be held whole. */
const PHONE_RUN = /^[+\d\s().-]+(?:\s*(?:x|ext\.?)\s*\d+)?$/i;

/**
 * {@link displayStoredPhone} with no-break spaces, so a contact line never
 * breaks inside the number. A stored note keeps its spaces. Screen only.
 */
export function displayStoredPhoneWhole(stored: string | null | undefined): string {
  const shown = displayStoredPhone(stored);
  return PHONE_RUN.test(shown) ? shown.replaceAll(" ", "\u00a0") : shown;
}

function reading(value: string): TypedReading {
  return { canonical: value, label: value };
}

// ---------------------------------------------------------------------------
// Name

function titleCaseWord(word: string): string {
  return word.toLowerCase().replace(/(^|[-'’])\p{L}/gu, (letter) => letter.toUpperCase());
}

/**
 * "SHARMA, PRIYA" and "PRIYA SHARMA" become "Priya Sharma". A name typed in
 * mixed case is left exactly as typed ("van der Berg", "McKay" are not
 * DiveDay's to fix), so this answers `null` for anything that was not shouted
 * or turned around.
 */
export function readTypedName(raw: string): TypedReading | null {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return null;
  const comma = text.indexOf(",");
  const shouted = /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text);
  if (comma > 0) {
    const last = text.slice(0, comma).trim();
    const first = text.slice(comma + 1).trim();
    if (!first) return null;
    const turned = `${first} ${last}`;
    const value = shouted ? turned.split(" ").map(titleCaseWord).join(" ") : turned;
    return reading(value);
  }
  if (!shouted || text.length < 2) return null;
  return reading(text.split(" ").map(titleCaseWord).join(" "));
}

// ---------------------------------------------------------------------------
// Money

/**
 * "95", "$95" and "95.00" are the same figure. The canonical form is the
 * major-unit string a number input would have submitted; the label is the
 * scanned form (principle 6: the ledger keeps the cents, a field shows "$95").
 */
export function readTypedMoney(
  raw: string,
  currency: string,
  locale = "en-US",
): TypedReading | null {
  const text = raw.trim();
  if (!text || text.startsWith("-")) return null;
  // The last separator followed by the currency's fraction digits is the decimal point ("62,50", "62.50").
  const stripped = text.replace(/[^\d.,]/g, "");
  if (!/\d/.test(stripped)) return null;
  const digitsOfFraction = currencyFractionDigits(currency);
  const lastSeparator = Math.max(stripped.lastIndexOf("."), stripped.lastIndexOf(","));
  let major: number;
  if (
    digitsOfFraction > 0 &&
    lastSeparator >= 0 &&
    stripped.length - lastSeparator - 1 <= digitsOfFraction &&
    stripped.length - lastSeparator - 1 > 0
  ) {
    const whole = stripped.slice(0, lastSeparator).replace(/[.,]/g, "");
    const fraction = stripped.slice(lastSeparator + 1);
    major = Number(`${whole || "0"}.${fraction}`);
  } else {
    major = Number(stripped.replace(/[.,]/g, ""));
  }
  if (!Number.isFinite(major) || major < 0 || major > maxPriceMajor(currency)) return null;
  const cents = majorToMinor(major, currency);
  return {
    canonical: String(major),
    label: formatMoneyScanned(cents, currency, locale),
  };
}
