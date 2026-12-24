import {
  type CertificationLevel,
  certificationRank,
} from "@/lib/certifications/certification-levels";
import { ageOnDate, JUNIOR_AGE_END } from "@/lib/people/age";
import { escapeRegExp } from "@/lib/platform/escape-regexp";
import { keysOf } from "@/lib/platform/typed-record";
import { splitNamesOf, withoutNameSuffix } from "./name-lines";
import { datesOn, hasCardNumber, RECORD_LINE_WORDS } from "./page-text";
import { AGENCY_CHECKS, type JudgedAgency } from "./query";
import { evidence, keptRecordWords } from "./record-words";
import type { AgencyCheckVerdict } from "./verdict";
import {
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
  TRAINER_WORDS,
} from "./wording";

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

/** What one folded line says, in this agency's wording. */
function lineReader(agency: JudgedAgency) {
  const oneDiver = ONE_RECORD_ONLY.has(agency);
  const everyLevelWording = Object.values(LEVEL_WORDING[agency]).flat().map(foldText);
  const everyListedWording = [
    ...Object.values(LISTED_CARD_WORDING[agency]).flat(),
    ...PASS_OVER_WORDING[agency],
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
  return {
    oneDiver,
    everyLevelWording,
    limiting,
    withoutCardNames,
    saysNoRecord,
    isFurniture,
    limits,
    ratingWords,
    isRecordLine,
  };
}

/** The page's lines, how to read them, and which of them carry the diver's name. Null without a name. */
function readLines(input: AgencyPageInput) {
  const rawLines = input.pageText
    .slice(0, PAGE_TEXT_MAX_LENGTH)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const lines = rawLines.map(foldText);
  const first = foldText(input.firstName);
  const last = foldText(input.lastName);
  if (!first || !last) return null;
  const reader = lineReader(input.agency);
  const { ratingWords } = reader;
  const { needs, dates: order } = AGENCY_CHECKS[input.agency];
  const levelWords = LEVEL_WORDING[input.agency];
  const wording = (levelWords[input.level] ?? []).map(foldText);
  const higherWording = keysOf(levelWords)
    .filter((level) => certificationRank(level) > certificationRank(input.level))
    .flatMap((level) => (levelWords[level] ?? []).map(foldText));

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
  return {
    rawLines,
    lines,
    last,
    reader,
    needs,
    order,
    wording,
    higherWording,
    namesDiver,
    splitNameAt,
  };
}

type AgencyPage = NonNullable<ReturnType<typeof readLines>>;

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

/** Where a record that starts on this name line ends, exclusive. */
function recordEnd(
  page: AgencyPage,
  { nameEnd, split, ownDate }: { nameEnd: number; split: boolean; ownDate: boolean },
): number {
  const { lines, last, order, namesDiver, splitNameAt } = page;
  const { oneDiver, saysNoRecord, isFurniture, limits, ratingWords, isRecordLine } = page.reader;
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
    if (split && !isRecordLine(line)) break;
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
  return to;
}

/** Every record on the page under the diver's name, whoever's it turns out to be. */
function recordsOn(page: AgencyPage): PageRecord[] {
  const { lines, order, namesDiver, splitNameAt } = page;
  const { saysNoRecord, ratingWords } = page.reader;
  const records: PageRecord[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const nameLine = splitNameAt(index);
    if (!nameLine && !namesDiver(index)) continue;
    const nameEnd = nameLine ? index + 1 : index;
    // A split name's lines carry no digit, so no date of their own.
    const ownDate = !nameLine && datesOn(lines[index] ?? "", order).length > 0;
    const to = recordEnd(page, { nameEnd, split: nameLine !== null, ownDate });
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
  return records;
}

/** A record's lines, folded and as written, its name (split or not) as the first. */
function recordLinesOf(page: AgencyPage, record: PageRecord, which: "folded" | "raw"): string[] {
  const source = which === "folded" ? page.lines : page.rawLines;
  if (!record.nameLine) return source.slice(record.from, record.to);
  return [record.nameLine[which], ...source.slice(record.nameEnd + 1, record.to)];
}

/** The birth date a DiveChek record carries: the first date on its birth-date line. */
function recordBirthDate(page: AgencyPage, record: PageRecord): string | null {
  if (record.birthDateLine === null) return null;
  return datesOn(page.lines[record.birthDateLine] ?? "", page.order)[0] ?? null;
}

/** The record carries what the lookup was typed with, so it is this diver's. */
function isThisDiver(page: AgencyPage, record: PageRecord, input: AgencyPageInput): boolean {
  const { needs, order } = page;
  const { oneDiver } = page.reader;
  if (record.echo) return false;
  const recordLines = recordLinesOf(page, record, "folded");
  if (oneDiver)
    return input.birthDate !== null && recordBirthDate(page, record) === input.birthDate;
  const hasNumber = hasCardNumber(recordLines, input.cardNumber);
  const { birthDate } = input;
  const hasBirthDate =
    birthDate !== null && recordLines.some((line) => datesOn(line, order).includes(birthDate));
  if (needs === "card_number") return hasNumber;
  if (needs === "birth_date") return hasBirthDate;
  return hasNumber || hasBirthDate;
}

function judgeRecord(page: AgencyPage, record: PageRecord, input: AgencyPageInput): RecordVerdict {
  const { reader, last } = page;
  const { oneDiver } = reader;
  const recordLines = recordLinesOf(page, record, "folded");
  // "Robert Smith Jr.": a suffix straight after the diver's last name on
  // their name line is part of the name, unless a level follows it
  // ("Smith Jr Open Water Diver" may be a junior rating, and stays one).
  recordLines[0] = withoutNameSuffix(recordLines[0] ?? "", last, reader.everyLevelWording);
  // On DiveChek the level is read from the birth date's line down.
  const levelLines = oneDiver
    ? record.birthDateLine === null
      ? []
      : recordLines.slice(record.birthDateLine - record.nameEnd)
    : recordLines;
  const juniorLevel = (line: string) =>
    reader.everyLevelWording.some(
      (phrase) => hasWords(line, `junior ${phrase}`) || hasWords(line, `jr ${phrase}`),
    );
  // A card's own name is not a limit: SSI's "Night & Limited Visibility
  // Diving" says nothing limited about the diver's card.
  const limited = recordLines.some((line) =>
    reader.limiting.some(
      (word) =>
        hasWords(reader.withoutCardNames(line), word) &&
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
    page.wording.some((phrase) => hasWords(line, phrase)) ||
    page.higherWording.some((phrase) => hasWords(reader.withoutCardNames(line), phrase));
  const numbered = !oneDiver || !input.cardNumber || hasCardNumber(recordLines, input.cardNumber);
  return levelLines.some(claimedOrHigher) && numbered ? "match" : "level_unconfirmed";
}

/**
 * The judge itself: the verdict, and the records it read as this diver's,
 * which are the only lines {@link agencyListedCards} may read.
 */
export function readAgencyPage(input: AgencyPageInput): {
  verdict: AgencyCheckVerdict;
  diverRecords: DiverRecord[];
} {
  const page = readLines(input);
  if (!page) return { verdict: { verdict: "unreadable" }, diverRecords: [] };
  const { lines } = page;
  const { oneDiver, saysNoRecord } = page.reader;
  const records = recordsOn(page);

  if (oneDiver && records.length > 0) {
    const divers = new Set(
      records.map((record) => recordBirthDate(page, record)).filter((date) => date !== null),
    );
    if (divers.size > 1 || lines.some((line) => SEVERAL_DIVERS.test(line))) {
      return { verdict: { verdict: "several_records" }, diverRecords: [] };
    }
  }

  const diverRecords: DiverRecord[] = [];
  let best: { verdict: RecordVerdict; evidence: string } | null = null;
  for (const record of records) {
    if (!isThisDiver(page, record, input)) continue;
    const verdict = judgeRecord(page, record, input);
    const raw = recordLinesOf(page, record, "raw");
    diverRecords.push({ raw, folded: recordLinesOf(page, record, "folded"), verdict });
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
