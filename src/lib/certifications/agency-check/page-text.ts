import { foldText } from "./wording";

export const MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
] as const;

export function monthNumber(word: string): number | null {
  const index = MONTH_NAMES.findIndex(
    (name) =>
      word === name || word === name.slice(0, 3) || (name === "september" && word === "sept"),
  );
  return index === -1 ? null : index + 1;
}

/** Every date written on a folded line, in either of its spellings, as `YYYY-MM-DD`. */
const DATE_ON_LINE =
  /(?<![\p{L}\p{N}])(?:(\d{4}) (\d{1,2}) (\d{1,2})|(\d{1,2}) (\d{1,2}) (\d{4})|(\d{1,2}) ([a-z]+) (\d{4})|([a-z]+) (\d{1,2}) (\d{4}))(?![\p{L}\p{N}])/gu;

function isoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The dates on a folded line. An all-numeric date whose day and month could
 * swap is read in the agency's order only; one that cannot (a day over 12) is
 * read the one way it can be.
 */
export function datesOn(foldedLine: string, order: "mdy" | "dmy"): string[] {
  const dates: string[] = [];
  for (const m of foldedLine.matchAll(DATE_ON_LINE)) {
    let date: string | null = null;
    if (m[1]) {
      date = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    } else if (m[4]) {
      const a = Number(m[4]);
      const b = Number(m[5]);
      const year = Number(m[6]);
      if (a > 12) date = isoDate(year, b, a);
      else if (b > 12) date = isoDate(year, a, b);
      else date = order === "mdy" ? isoDate(year, a, b) : isoDate(year, b, a);
    } else if (m[7]) {
      const month = monthNumber(m[8] ?? "");
      date = month ? isoDate(Number(m[9]), month, Number(m[7])) : null;
    } else if (m[10]) {
      const month = monthNumber(m[10]);
      date = month ? isoDate(Number(m[12]), month, Number(m[11])) : null;
    }
    if (date) dates.push(date);
  }
  return dates;
}

export function compact(text: string): string {
  return foldText(text).replace(/\s+/g, "");
}

/**
 * Whether the record carries this card number **as a whole**: some run of its
 * words, joined, is the number. A number the shop typed short, or the tail of a
 * longer one, is another card; separators the page puts inside a
 * number (`1506 AB 1234`, `N-12345`) still read as one.
 */
export function hasCardNumber(record: readonly string[], cardNumber: string | null): boolean {
  const number = cardNumber ? compact(cardNumber) : "";
  if (number.length < 3) return false;
  const words = foldText(record.join(" ")).split(" ");
  for (let start = 0; start < words.length; start += 1) {
    let joined = "";
    for (let end = start; end < words.length && joined.length < number.length; end += 1) {
      joined += words[end];
      if (joined === number) return true;
    }
  }
  return false;
}

/**
 * Words a line about one of the diver's cards may carry besides the card's
 * own name, its dates and its numbers. Anything else on a line is a word
 * nobody explained (another diver's name, a pro rating, a course in
 * progress), and the record is read no further.
 */
export const RECORD_LINE_WORDS = new Set([
  "date",
  "of",
  "birth",
  "birthdate",
  "dob",
  "born",
  "certified",
  "certification",
  "certifications",
  "cert",
  "issued",
  "issue",
  "card",
  "number",
  "no",
  "id",
  "diver",
  "member",
  "level",
  "rating",
  "padi",
  "ssi",
  "naui",
  "sdi",
  "tdi",
  "gue",
  "cmas",
  ...MONTH_NAMES,
  ...MONTH_NAMES.map((name) => name.slice(0, 3)),
  "sept",
]);
