import { MIN_CARD_NUMBER_LENGTH } from "@/lib/certifications/card-number";
import {
  type CertificationLevel,
  certificationRank,
} from "@/lib/certifications/certification-levels";
import { ageOnDate, JUNIOR_AGE_END } from "@/lib/people/age";
import { escapeRegExp } from "@/lib/platform/escape-regexp";
import { entriesOf, keysOf } from "@/lib/platform/typed-record";
import { AGENCY_CHECKS, type JudgedAgency } from "./query";
import type { AgencyCheckVerdict } from "./verdict";
import {
  type AgencyListedKind,
  BUNDLED_NITROX,
  EVIDENCE_MAX_LENGTH,
  foldText,
  hasWords,
  LEVEL_WORDING,
  LIMITING_WORDS,
  LISTED_CARD_WORDING,
  NO_RECORD_WORDS,
  ONE_RECORD_ONLY,
  PAGE_FURNITURE_WORDS,
  PAGE_TEXT_MAX_LENGTH,
  PASS_OVER_WORDING,
  RECORD_LINES,
  SEARCH_CONTROL_LINES,
  SEVERAL_DIVERS,
  SPECIALTY_SUFFIX,
  TRAINER_WORDS,
} from "./wording";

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

function monthNumber(word: string): number | null {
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

function compact(text: string): string {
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

/** How sure each verdict about one of this diver's records is: the best wins. */
const RECORD_RANK = {
  level_unconfirmed: 1,
  limited_card: 2,
  junior_under_15: 3,
  match: 4,
} as const;
type RecordVerdict = keyof typeof RECORD_RANK;

/**
 * Decide what an agency's results page says about one card. Pure: the same
 * text, card, diver and day always give the same verdict.
 *
 * `birthDate` and `cardNumber` are what the shop holds, whichever the lookup
 * typed: a PADI card's number is never typed into DiveChek, but the record
 * must carry it when the card has one. `today` is the day of the check
 * (`YYYY-MM-DD`), for a junior rating's age.
 */
export function judgeAgencyPage(input: AgencyPageInput): AgencyCheckVerdict {
  return readAgencyPage(input).verdict;
}

export function matchShowsNumber(input: AgencyPageInput, number: string | null): boolean {
  return readAgencyPage(input).diverRecords.some(
    (record) => record.verdict === "match" && hasCardNumber(record.folded, number),
  );
}

/** What the judge is given: the card and diver as the shop holds them, and the page. */
export type AgencyPageInput = {
  agency: JudgedAgency;
  level: CertificationLevel;
  firstName: string;
  lastName: string;
  birthDate: string | null;
  cardNumber: string | null;
  today: string;
  pageText: string;
};

/** One record the judge read as this diver's: its lines as written and folded, and its verdict. */
export type DiverRecord = { raw: string[]; folded: string[]; verdict: RecordVerdict };

/**
 * The judge itself: the verdict, and the records it read as this diver's,
 * which are the only lines {@link agencyListedCards} may read.
 */
// length-ok: over the limit when the rule was set
export function readAgencyPage(input: AgencyPageInput): {
  verdict: AgencyCheckVerdict;
  diverRecords: DiverRecord[];
} {
  const rawLines = input.pageText
    .slice(0, PAGE_TEXT_MAX_LENGTH)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const lines = rawLines.map(foldText);
  const first = foldText(input.firstName);
  const last = foldText(input.lastName);
  if (!first || !last) return { verdict: { verdict: "unreadable" }, diverRecords: [] };
  const { needs, dates: order } = AGENCY_CHECKS[input.agency];
  const oneDiver = ONE_RECORD_ONLY.has(input.agency);
  const levelWords = LEVEL_WORDING[input.agency];
  const wording = (levelWords[input.level] ?? []).map(foldText);
  const higherWording = keysOf(levelWords)
    .filter((level) => certificationRank(level) > certificationRank(input.level))
    .flatMap((level) => (levelWords[level] ?? []).map(foldText));
  const everyLevelWording = Object.values(levelWords).flat().map(foldText);
  const everyListedWording = [
    ...Object.values(LISTED_CARD_WORDING[input.agency]).flat(),
    ...PASS_OVER_WORDING[input.agency],
  ].map(foldText);
  const limiting: readonly string[] = oneDiver
    ? LIMITING_WORDS
    : [...LIMITING_WORDS, ...TRAINER_WORDS];
  const withoutCardNames = (line: string) =>
    everyListedWording
      .reduce((rest, phrase) => ` ${rest} `.split(` ${phrase} `).join(" "), line)
      .replace(/ +/g, " ")
      .trim();
  const saysNoRecord = (line: string) => NO_RECORD_WORDS.some((phrase) => hasWords(line, phrase));
  const isFurniture = (line: string) =>
    PAGE_FURNITURE_WORDS.some((phrase) => line === phrase || line.startsWith(`${phrase} `)) ||
    SEARCH_CONTROL_LINES.some((control) => line === control);
  const limits = (line: string) => limiting.some((word) => hasWords(withoutCardNames(line), word));
  const ratingWords = (line: string) =>
    everyLevelWording.some((phrase) => hasWords(line, phrase)) ||
    everyListedWording.some((phrase) => hasWords(line, phrase)) ||
    limiting.some((word) => hasWords(line, word));
  // Longest first, so "Advanced Scuba Diver" is taken whole before "Scuba Diver".
  const recordLinePhrases = [...everyLevelWording, ...everyListedWording, ...limiting].sort(
    (a, b) => b.length - a.length,
  );
  /**
   * A line every word of which a record line may carry: a rating's, card's or
   * limit's words, digits, and the few words in `RECORD_LINE_WORDS`.
   */
  const isRecordLine = (line: string) => {
    let rest = ` ${line} `;
    for (const phrase of recordLinePhrases) rest = rest.split(` ${phrase} `).join("  ");
    return rest
      .trim()
      .split(/ +/)
      .every((word) => !word || /\p{N}/u.test(word) || RECORD_LINE_WORDS.has(word));
  };

  // First and last on one line, in order with any middle names between, or
  // "Last, First": the comma is read before folding drops it.
  const forward = new RegExp(`(^| )${escapeRegExp(first)}( \\S+)* ${escapeRegExp(last)}( |$)`);
  const reversed = new RegExp(`(^| )${escapeRegExp(last)} ?, ?${escapeRegExp(first)}( |$)`);
  const commaFolded = rawLines.map((line) =>
    line
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}&,]+/gu, " ")
      .replace(/ ?, ?/g, " , ")
      .trim(),
  );
  const namesDiver = (index: number) =>
    forward.test(lines[index] ?? "") || reversed.test(commaFolded[index] ?? "");
  const splitNameAt = splitNamesOf(rawLines, lines, { first, last, nameIsRating: ratingWords });

  /**
   * A record runs from its name line (`from`, or the pair `from`..`nameEnd`
   * when the name is split over two labelled lines) to `to`, exclusive.
   * `nameLine` is a split name read as one line, given names first.
   */
  type PageRecord = {
    from: number;
    nameEnd: number;
    to: number;
    birthDateLine: number | null;
    nameLine: { raw: string; folded: string } | null;
    /**
     * Possibly the search form echoed back, not a result: never this diver's
     * record and never a namesake, but on DiveChek still a birth date under
     * the name, so a second diver laid out this way is still counted.
     */
    echo: boolean;
  };
  const records: PageRecord[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const nameLine = splitNameAt(index);
    if (!nameLine && !namesDiver(index)) continue;
    const nameEnd = nameLine ? index + 1 : index;
    // A split name's lines carry no digit, so no date of their own.
    const ownDate = !nameLine && datesOn(lines[index] ?? "", order).length > 0;
    let to = nameEnd + 1;
    while (to < lines.length && to <= nameEnd + RECORD_LINES) {
      const line = lines[to] ?? "";
      if (saysNoRecord(line)) break;
      if (isFurniture(line)) {
        // "Request Certification (pending)": the limit is still read.
        if (limits(line)) to += 1;
        break;
      }
      // A record laid out under labels holds only a record's kinds of lines:
      // "Federation: FFESSM" or another diver's labeled name ends it.
      if (nameLine && !isRecordLine(line)) break;
      if (oneDiver) {
        if (namesDiver(to) || splitNameAt(to)) break;
        // The birth date's own line, right under a name line without one.
        const birthDateLine = to === nameEnd + 1 && !ownDate && datesOn(line, order).length > 0;
        if (!birthDateLine && !ratingWords(line)) {
          // Another diver's bare name, or their name and birth date.
          if (!/\d/.test(line) || datesOn(line, order).length > 0) break;
        }
      } else if (hasWords(line, last)) {
        break;
      }
      to += 1;
    }
    // A page that echoes the search ("Results for Jane Smith") above its own
    // "no results" has not found her.
    if (lines.slice(index, to).some(saysNoRecord) || saysNoRecord(lines[to] ?? "")) continue;
    // The search form echoed back under its labels ("First Name: Lena") with a
    // level from the site's menus below is no result: a record laid out under
    // labels dates or numbers its card on the rating's own line.
    const echo =
      nameLine !== null &&
      !lines.slice(nameEnd + 1, to).some((l) => ratingWords(l) && /\p{N}/u.test(l));
    const birthDateLine = ownDate
      ? index
      : nameEnd + 1 < to && datesOn(lines[nameEnd + 1] ?? "", order).length > 0
        ? nameEnd + 1
        : null;
    records.push({ from: index, nameEnd, to, birthDateLine, nameLine, echo });
  }

  /** A record's lines, folded and as written, its name (split or not) as the first. */
  const recordLinesOf = (record: PageRecord, which: "folded" | "raw"): string[] => {
    const source = which === "folded" ? lines : rawLines;
    if (!record.nameLine) return source.slice(record.from, record.to);
    return [record.nameLine[which], ...source.slice(record.nameEnd + 1, record.to)];
  };

  /** The birth date a DiveChek record carries: the first date on its birth-date line. */
  const recordBirthDate = (record: PageRecord) =>
    record.birthDateLine === null
      ? null
      : (datesOn(lines[record.birthDateLine] ?? "", order)[0] ?? null);

  /** The record carries what the lookup was typed with, so it is this diver's. */
  const isThisDiver = (record: PageRecord): boolean => {
    if (record.echo) return false;
    const recordLines = recordLinesOf(record, "folded");
    if (oneDiver) return input.birthDate !== null && recordBirthDate(record) === input.birthDate;
    const hasNumber = hasCardNumber(recordLines, input.cardNumber);
    const { birthDate } = input;
    const hasBirthDate =
      birthDate !== null && recordLines.some((line) => datesOn(line, order).includes(birthDate));
    if (needs === "card_number") return hasNumber;
    if (needs === "birth_date") return hasBirthDate;
    return hasNumber || hasBirthDate;
  };

  if (oneDiver && records.length > 0) {
    const divers = new Set(records.map(recordBirthDate).filter((date) => date !== null));
    if (divers.size > 1 || lines.some((line) => SEVERAL_DIVERS.test(line))) {
      return { verdict: { verdict: "several_records" }, diverRecords: [] };
    }
  }

  const judgeRecord = (record: PageRecord): RecordVerdict => {
    const recordLines = recordLinesOf(record, "folded");
    // "Robert Smith Jr.": a suffix straight after the diver's last name on
    // their name line is part of the name, unless a level follows it
    // ("Smith Jr Open Water Diver" may be a junior rating, and stays one).
    recordLines[0] = withoutNameSuffix(recordLines[0] ?? "", last, everyLevelWording);
    // On DiveChek the level is read from the birth date's line down.
    const levelLines = oneDiver
      ? record.birthDateLine === null
        ? []
        : recordLines.slice(record.birthDateLine - record.nameEnd)
      : recordLines;
    const juniorLevel = (line: string) =>
      everyLevelWording.some(
        (phrase) => hasWords(line, `junior ${phrase}`) || hasWords(line, `jr ${phrase}`),
      );
    // A card's own name is not a limit: SSI's "Night & Limited Visibility
    // Diving" says nothing limited about the diver's card.
    const limited = recordLines.some((line) =>
      limiting.some(
        (word) =>
          hasWords(withoutCardNames(line), word) &&
          !(oneDiver && (word === "junior" || word === "jr") && juniorLevel(line)),
      ),
    );
    if (limited) return "limited_card";
    if (oneDiver && recordLines.some(juniorLevel)) {
      if (!input.birthDate || ageOnDate(input.birthDate, input.today) < JUNIOR_AGE_END) {
        return "junior_under_15";
      }
    }
    const claimedOrHigher = (line: string) =>
      wording.some((phrase) => hasWords(line, phrase)) ||
      higherWording.some((phrase) => hasWords(withoutCardNames(line), phrase));
    const numbered = !oneDiver || !input.cardNumber || hasCardNumber(recordLines, input.cardNumber);
    return levelLines.some(claimedOrHigher) && numbered ? "match" : "level_unconfirmed";
  };

  const diverRecords: DiverRecord[] = [];
  let best: { verdict: RecordVerdict; evidence: string } | null = null;
  for (const record of records) {
    if (!isThisDiver(record)) continue;
    const verdict = judgeRecord(record);
    const raw = recordLinesOf(record, "raw");
    diverRecords.push({ raw, folded: recordLinesOf(record, "folded"), verdict });
    if (!best || RECORD_RANK[verdict] > RECORD_RANK[best.verdict]) {
      // A match's words become the card's review note: its lines keep only
      // what is the diver's (S1, and the security review's defense in depth:
      // a neighbour's name inside the window is never kept). Anything short
      // of a match is shown once and kept nowhere, with every word a staffer
      // reads it by.
      best = {
        verdict,
        evidence: evidence(verdict === "match" ? keptRecordWords(raw, input) : raw),
      };
    }
  }
  if (best) return { verdict: best, diverRecords };
  // Someone by this name, never with this birth date or number: another
  // person, whose lines are not the shop's to keep.
  if (records.some((record) => !record.echo)) {
    return { verdict: { verdict: "namesake" }, diverRecords };
  }
  if (lines.some(saysNoRecord)) return { verdict: { verdict: "no_record" }, diverRecords };
  return { verdict: { verdict: "unreadable" }, diverRecords };
}

/**
 * Labels a page may print before a diver's given names or family name, folded:
 * the same labels the extension's DiveChek excerpt keeps (`excerptAroundName`
 * in `extension/excerpt.js`). A label says which part of the name its line holds.
 */
export const NAME_PART_LABELS = {
  given: ["first name", "given name", "forename", "nombre"],
  family: ["last name", "family name", "surname", "apellido", "apellidos"],
} as const;
/** The most words besides the diver's own first or last name a split line may hold. */
export const SPLIT_NAME_EXTRA_WORDS = 3;

type NamePart = { part: "given" | "family"; words: string[]; rawValue: string };

/** A line made of one name label and the words after it, as written and folded. */
function labelledNamePart(raw: string, folded: string): NamePart | null {
  for (const part of ["given", "family"] as const) {
    for (const label of NAME_PART_LABELS[part]) {
      if (!folded.startsWith(`${label} `)) continue;
      // The raw tokens after the label's words, so the name keeps its accents.
      const labelWords = label.split(" ").length;
      const tokens = raw.split(" ").filter(Boolean);
      let consumed = 0;
      let at = 0;
      while (at < tokens.length && consumed < labelWords) {
        consumed += foldText(tokens[at] ?? "")
          .split(" ")
          .filter(Boolean).length;
        at += 1;
      }
      // A token that holds both the label's end and the name ("Name:Lena") is not read.
      if (consumed !== labelWords) return null;
      return {
        part,
        words: folded.slice(label.length + 1).split(" "),
        rawValue: tokens.slice(at).join(" "),
      };
    }
  }
  return null;
}

/**
 * **A diver's name split over two adjacent labelled lines** ("First name:
 * Lena" over "Last name: Ortiz", either order), read as one name line, given
 * names first. Returns, for a line index, that name when a pair starting
 * there is the diver's, else null.
 *
 * Labelled name lines are paired **top to bottom, once**: the first two
 * adjacent lines with different labels are a pair, then the next two after
 * them, so one record's family line never pairs with the next record's given
 * line ("Surname: Lee / Given name: Lena / Surname: Ortiz / Given name: Mark"
 * is Lena Lee and Mark Ortiz, never Lena Ortiz). A pair with a stray labelled
 * name line straight above or below it is refused: which line belongs to whom
 * is a person's call.
 *
 * Narrow on purpose: each line is one label and only a name, the given line
 * starts with the diver's first name and the family line ends with their last
 * (hyphenated names read as they do on one line), a few middle names or
 * particles at most, no digit, and no word a rating, limit or trainer's title
 * could be.
 *
 * `excerptAroundName` in `extension/excerpt.js` reads pairs the same way, so the
 * DiveChek excerpt judges as the whole page does: a change here is a change
 * there, held by `agency-check.fuzz.test.ts`.
 */
function splitNamesOf(
  rawLines: readonly string[],
  lines: readonly string[],
  diver: { first: string; last: string; nameIsRating: (folded: string) => boolean },
): (index: number) => { raw: string; folded: string } | null {
  const parts = lines.map((line, index) => labelledNamePart(rawLines[index] ?? "", line));
  const pairStarts = new Set<number>();
  const paired = new Set<number>();
  for (let index = 0; index + 1 < parts.length; ) {
    const a = parts[index];
    const b = parts[index + 1];
    if (a && b && a.part !== b.part) {
      pairStarts.add(index);
      paired.add(index);
      paired.add(index + 1);
      index += 2;
    } else {
      index += 1;
    }
  }
  const stray = (index: number) => parts[index] != null && !paired.has(index);
  const firstWords = diver.first.split(" ");
  const lastWords = diver.last.split(" ");
  return (index) => {
    if (!pairStarts.has(index) || stray(index - 1) || stray(index + 2)) return null;
    const a = parts[index];
    const b = parts[index + 1];
    if (!a || !b) return null;
    const given = a.part === "given" ? a : b;
    const family = a.part === "given" ? b : a;
    if (
      given.words.slice(0, firstWords.length).join(" ") !== diver.first ||
      family.words.slice(-lastWords.length).join(" ") !== diver.last
    ) {
      return null;
    }
    if (
      given.words.length > firstWords.length + SPLIT_NAME_EXTRA_WORDS ||
      family.words.length > lastWords.length + SPLIT_NAME_EXTRA_WORDS
    ) {
      return null;
    }
    const folded = `${given.words.join(" ")} ${family.words.join(" ")}`;
    if (/\p{N}/u.test(folded) || diver.nameIsRating(folded)) return null;
    if (TRAINER_WORDS.some((word) => hasWords(folded, word))) return null;
    return { raw: `${given.rawValue} ${family.rawValue}`, folded };
  };
}

/**
 * A folded name line without "jr" or "junior" straight after the diver's last
 * name ("Robert Smith Jr."), unless a level's words follow it.
 */
function withoutNameSuffix(line: string, last: string, levelWording: readonly string[]): string {
  let out = ` ${line} `;
  for (const suffix of ["jr", "junior"]) {
    const at = out.indexOf(` ${last} ${suffix} `);
    if (at < 0) continue;
    const after = out.slice(at + last.length + suffix.length + 3);
    if (levelWording.some((phrase) => ` ${after}`.startsWith(` ${phrase} `))) continue;
    out = `${out.slice(0, at)} ${last} ${after}`;
  }
  return out.replace(/ +/g, " ").trim();
}

export function evidence(lines: readonly string[]): string {
  const joined = lines.join(" · ");
  return joined.length > EVIDENCE_MAX_LENGTH
    ? `${joined.slice(0, EVIDENCE_MAX_LENGTH - 1).trimEnd()}…`
    : joined;
}

/** One phrase a record line may be explained by, folded, with what it offers. */
type RecordPhrase = {
  folded: string;
  /** The card it offers, in the agency's words; none for a level or a pass-over. */
  offers: { kind: AgencyListedKind; word: string } | null;
};

/**
 * Every phrase that explains a line of this agency's record: its listed cards
 * (and "<name> Specialty" where it writes that), a level that bundles nitrox,
 * its levels and its pass-over cards. Longest first, so "Enriched Air Nitrox
 * Diver" is taken whole before "Nitrox Diver".
 */
export function recordPhrases(agency: JudgedAgency): RecordPhrase[] {
  const offered: RecordPhrase[] = [];
  for (const [kind, words] of entriesOf(LISTED_CARD_WORDING[agency])) {
    for (const word of words ?? []) {
      offered.push({ folded: foldText(word), offers: { kind, word } });
      if (SPECIALTY_SUFFIX.has(agency)) {
        offered.push({ folded: foldText(`${word} Specialty`), offers: { kind, word } });
      }
    }
  }
  for (const word of BUNDLED_NITROX[agency] ?? []) {
    offered.push({ folded: foldText(word), offers: { kind: "nitrox", word } });
  }
  const explained = [...Object.values(LEVEL_WORDING[agency]).flat(), ...PASS_OVER_WORDING[agency]]
    .map((word) => ({ folded: foldText(word), offers: null }))
    .filter((phrase) => !offered.some((other) => other.folded === phrase.folded));
  return [...offered, ...explained].sort((a, b) => b.folded.length - a.folded.length);
}

/**
 * **A record's name line, cut to what is the diver's** (S1 of the layer 3
 * review). The line may go on to name the instructor, their dive centre or
 * anyone else; the card keeps only the diver's name as matched, the
 * certifications' names in the agency's words, and the dates and numbers.
 */
function nameLineWords(
  raw: string,
  input: Pick<AgencyPageInput, "firstName" | "lastName">,
  phrases: readonly RecordPhrase[],
  options: { labels?: boolean } = {},
): string {
  const tokens = raw.split(" ").filter(Boolean);
  // Each token's folded words, flattened, remembering which token each came from.
  const words: { word: string; token: number }[] = [];
  tokens.forEach((token, index) => {
    for (const word of foldText(token).split(" ").filter(Boolean)) {
      words.push({ word, token: index });
    }
  });
  const keep = new Set<number>();
  const first = foldText(input.firstName);
  const last = foldText(input.lastName);
  const at = (word: string, from = 0) =>
    words.findIndex((entry, index) => index >= from && entry.word === word);
  const firstAt = at(first);
  const lastAfter = firstAt >= 0 ? at(last, firstAt + 1) : -1;
  const lastAt = at(last);
  const firstAfter = lastAt >= 0 ? at(first, lastAt + 1) : -1;
  const span: [number, number] | null =
    lastAfter >= 0 ? [firstAt, lastAfter] : firstAfter >= 0 ? [lastAt, firstAfter] : null;
  if (span) {
    for (
      let token = words[span[0]]?.token ?? 0;
      token <= (words[span[1]]?.token ?? -1);
      token += 1
    ) {
      keep.add(token);
    }
  }
  for (const phrase of phrases) {
    const parts = phrase.folded.split(" ");
    for (let start = 0; start + parts.length <= words.length; start += 1) {
      if (parts.every((part, offset) => words[start + offset]?.word === part)) {
        for (let offset = 0; offset < parts.length; offset += 1) {
          const word = words[start + offset];
          if (word) keep.add(word.token);
        }
      }
    }
  }
  const hasDigit = (index: number) => /\p{N}/u.test(tokens[index] ?? "");
  tokens.forEach((token, index) => {
    const folded = foldText(token);
    if (hasDigit(index)) keep.add(index);
    // Under the name line: "Date of birth:", "Card #", "·", and the diver's own name.
    else if (
      options.labels &&
      (!folded ||
        folded
          .split(" ")
          .every((word) => RECORD_LINE_WORDS.has(word) || word === first || word === last))
    ) {
      keep.add(index);
    }
    // A month's name inside a date: "12 Apr 1990".
    else if (monthNumber(foldText(token)) && (hasDigit(index - 1) || hasDigit(index + 1))) {
      keep.add(index);
    }
  });
  return tokens.filter((_, index) => keep.has(index)).join(" ");
}

/**
 * **A record's lines, cut to what is the diver's**, for a review note: the
 * name line as {@link nameLineWords} cuts it, and each line under it kept to
 * the diver's name, the certifications' names in the agency's words, dates,
 * numbers and a record's own labels (`RECORD_LINE_WORDS`). A neighbour's
 * "Mark Lee" inside the window, or an instructor's name after a DiveChek
 * row's date, is never kept. A line left with nothing is dropped.
 */
export function keptRecordWords(
  raw: readonly string[],
  input: Pick<AgencyPageInput, "agency" | "firstName" | "lastName">,
): string[] {
  const phrases = recordPhrases(input.agency);
  const [nameLine, ...rest] = raw;
  if (nameLine === undefined) return [];
  return [
    nameLineWords(nameLine, input, phrases),
    ...rest.map((line) => nameLineWords(line, input, phrases, { labels: true })),
  ].filter((line) => /[\p{L}\p{N}]/u.test(line));
}

/**
 * The number printed on a listed card's own line, at an agency that numbers
 * each card: exactly one token with a digit that is not part of a date, not
 * the checked card's own number, and long enough to be a card number.
 */
export function cardNumberOn(raw: string, checkedNumber: string | null): string | null {
  const checked = checkedNumber ? compact(checkedNumber) : "";
  const dateLike = /^(\d{1,4}[-./]\d{1,2}[-./]\d{1,4}|\d{1,2}|\d{4})$/;
  const candidates = raw
    .split(" ")
    .map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(
      (token) =>
        /\p{N}/u.test(token) &&
        !dateLike.test(token) &&
        token.length >= MIN_CARD_NUMBER_LENGTH &&
        compact(token) !== checked,
    );
  return candidates.length === 1 ? (candidates[0] ?? null) : null;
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
