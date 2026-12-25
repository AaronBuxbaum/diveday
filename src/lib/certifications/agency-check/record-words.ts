import { MIN_CARD_NUMBER_LENGTH } from "@/lib/certifications/card-number";
import { entriesOf } from "@/lib/platform/typed-record";
import { compact, monthNumber, RECORD_LINE_WORDS } from "./page-text";
import type { JudgedAgency } from "./query";
import {
  type AgencyListedKind,
  BUNDLED_NITROX,
  EVIDENCE_MAX_LENGTH,
  foldText,
  LEVEL_WORDING,
  LISTED_CARD_WORDING,
  PASS_OVER_WORDING,
  SPECIALTY_SUFFIX,
} from "./wording";

type DiverName = { firstName: string; lastName: string };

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
  input: DiverName,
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
  input: DiverName & { agency: JudgedAgency },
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
