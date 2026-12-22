import type { DiveSpecialty } from "@/db/schema";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { IMPORT_AGENCIES, type ImportAgency, type ImportLevel } from "./fields";

/**
 * Read the agency a cell names, or `other`. Whole tokens, never substrings:
 * "Guest Booking" and "Ligue Francophone" contain `gue` and must not read as
 * GUE cards; the agency prints on the incident export, so a confidently wrong
 * label is worse than an honest `other`. Splits on non-alphanumerics, Unicode-aware.
 */
export function normalizeAgency(raw: string | undefined): {
  agency: ImportAgency;
  recognized: boolean;
} {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return { agency: "other", recognized: false };
  const tokens = value.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const direct = IMPORT_AGENCIES.find(
    (agency) =>
      agency !== "other" &&
      agencySpellings(agency).some((spelling) => containsRun(tokens, spelling)),
  );
  if (direct) return { agency: direct, recognized: true };
  return { agency: "other", recognized: false };
}

/**
 * Spellings of an agency beyond its one-token code, each a run of whole tokens.
 * Bare "NSS" is absent: that is the National Speleological Society.
 */
const LONG_AGENCY_SPELLINGS: Partial<Record<ImportAgency, readonly (readonly string[])[]>> = {
  nss_cds: [
    ["nss", "cds"],
    ["nsscds"],
    ["nss", "cave", "diving", "section"],
    ["national", "speleological", "society", "cave", "diving", "section"],
  ],
  nacd: [["national", "association", "for", "cave", "diving"]],
  iantd: [
    ["international", "association", "of", "nitrox", "and", "technical", "divers"],
    // "Nitrox & Technical": the splitter drops the ampersand with the spaces.
    ["international", "association", "of", "nitrox", "technical", "divers"],
  ],
};

function agencySpellings(agency: ImportAgency): readonly (readonly string[])[] {
  return [[agency], ...(LONG_AGENCY_SPELLINGS[agency] ?? [])];
}

/** Whether `run` appears in `tokens` as consecutive whole tokens. */
function containsRun(tokens: readonly string[], run: readonly string[]): boolean {
  for (let start = 0; start + run.length <= tokens.length; start += 1) {
    if (run.every((token, offset) => tokens[start + offset] === token)) return true;
  }
  return false;
}

/** A certification name as a specialty gate, checked before `normalizeLevel` so "Advanced Wreck" is wreck, not AOW. */
export function normalizeSpecialty(raw: string | null | undefined): DiveSpecialty | null {
  return specialtiesNamed(raw)[0] ?? null;
}

/**
 * Every specialty a cell names, scanned across the whole cell (delimiters are not
 * dependable). Safe as separate cards: one agency number identifies the diver.
 * Each pattern requires the dive word, so "Deep Blue Club" is no card.
 */
export function specialtiesNamed(raw: string | null | undefined): DiveSpecialty[] {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return [];
  const found: DiveSpecialty[] = [];
  if (/\bdry.?suit\b/.test(value)) found.push("drysuit");
  if (/\bwreck\b/.test(value)) found.push("wreck");
  if (/\bnight\b/.test(value)) found.push("night");
  // Only a cell that names cavern: which cave card covers a cavern gate is the
  // staffer's call (ADR 20260718-specialty-site-cert-requirements).
  if (/\bcavern\b/.test(value)) found.push("cavern");
  // Known over-match, left alone: PADI's Deep Adventure Dive reads as a Deep card.
  // The dock still holds: an imported specialty clears its gate only after the
  // card-sighting attestation (H-20260725-two-findings-dive-domain). Revisit if
  // admission ever requires a confirmed card.
  if (/\bdeep\b/.test(value)) found.push("deep");
  return found;
}

/**
 * A technical, mixed-gas or overhead rating: not a rung on the recreational
 * ladder, so it imports as nothing, with a reason. A ladder card clears its gate
 * on `status` alone, so "TDI Advanced Nitrox" read as AOW would be a clearance
 * nobody granted. `dpv` is not here (a recreational specialty); `cave` stays
 * (ADR 20260718-specialty-site-cert-requirements amendment).
 */
const TECHNICAL_CERT =
  /\btrimix\b|\bhelitrox\b|\brebreather\b|\bccr\b|\bscr\b|\bcave\b|\bmine\b|decompression|\bdeco\b|\btec\b|\btech\b|technical|extended range|mixed gas|gas blender|hypoxic|normoxic|advanced nitrox|\bsump\b/;

/** Discipline words: with one present, "advanced" qualifies the discipline, not the AOW rung. */
const DISCIPLINE_QUALIFIER =
  /nitrox|eanx|enriched|trimix|helitrox|rebreather|\bccr\b|\bscr\b|cave|cavern|wreck|sidemount|side mount|deco|\bgas\b|\btec\b|\btech\b|technical|extended range|\bice\b|sump|\bdpv\b|scooter|photo|video|search|recovery|navigation|\bnav\b|night|dry.?suit|\bdeep\b|altitude|\bboat\b|\bdrift\b/;

/** True when a cell names a technical/overhead rating DiveDay does not model. */
export function isTechnicalCertName(raw: string | null | undefined): boolean {
  return TECHNICAL_CERT.test((raw ?? "").trim().toLowerCase());
}

/** Map a free-text level to a ladder rung, or null when it is not a rung we gate on. */
export function normalizeLevel(raw: string | undefined): ImportLevel | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return null;
  // Never bend a technical rating onto the ladder: a mistake is a clearance nobody granted.
  if (TECHNICAL_CERT.test(value)) return null;
  // Order matters: "advanced open water" contains "open water".
  // An Assistant Instructor is never the instructor rung; divemaster is the highest it proves.
  if (/assistant instructor|\bai\b/.test(value)) return "divemaster";
  if (/instructor|owsi|\bidc\b|\bmsdt\b/.test(value)) return "instructor";
  if (/divemaster|dive master|\bdm\b/.test(value)) return "divemaster";
  if (/rescue/.test(value)) return "rescue";
  // "advanced" is the AOW rung only when it isn't qualifying another discipline.
  // "AOW" and SSI's "Advanced Adventurer" are the rung; "Advanced Nitrox" is not.
  if (/\baow\b|\bowa\b/.test(value)) return "advanced_open_water";
  if (/advanced/.test(value) && !DISCIPLINE_QUALIFIER.test(value)) return "advanced_open_water";
  if (/open.?water|\bow\b|\bowd\b|open water diver/.test(value)) return "open_water";
  return null;
}

/** Bounds match the hand-entry form; an overlong cell would overflow the btree index and abort the import. */
const MIN_CARD_NUMBER_LENGTH = 2;
const MAX_CARD_NUMBER_LENGTH = 120;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A date off an import row, from the formats real exports emit. Ambiguous
 * `05/04/2030` reads month-first unless the first part is > 12; callers report
 * the reading. Null for a year outside 1900–2200 (a sentinel or a typo).
 */
export function parseCardDate(raw: string | null | undefined): {
  date: CalendarDate;
  assumedMonthFirst: boolean;
} | null {
  const value = (raw ?? "").trim();
  if (!value) return null;

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const slash = /^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/.exec(value);
  const named = /^(\d{1,2})[\s-]([a-zA-Z]{3,})[\s-](\d{2,4})$/.exec(value);
  const namedFirst = /^([a-zA-Z]{3,})[\s-](\d{1,2}),?[\s-]?(\d{2,4})$/.exec(value);

  let year: number;
  let month: number;
  let day: number;
  let assumedMonthFirst = false;
  // Only a year the file actually wrote in two digits gets a century added; a
  // written-out "0000" is a bad value, not shorthand for 2000.
  let yearWasTwoDigit = false;

  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (slash) {
    const first = Number(slash[1]);
    const second = Number(slash[2]);
    // > 12 can only be a day, so that file is day-first; otherwise assume the
    // month-first reading the guides' own systems emit.
    assumedMonthFirst = first <= 12;
    month = assumedMonthFirst ? first : second;
    day = assumedMonthFirst ? second : first;
    year = Number(slash[3]);
    yearWasTwoDigit = slash[3]?.length === 2;
  } else if (named || namedFirst) {
    const match = named ?? namedFirst;
    if (!match) return null;
    const monthName = named ? match[2] : match[1];
    if (!monthName) return null;
    const index = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase());
    if (index < 0) return null;
    month = index + 1;
    day = Number(named ? match[1] : match[2]);
    year = Number(match[3]);
    yearWasTwoDigit = match[3]?.length === 2;
  } else {
    return null;
  }

  // A two-digit year is this century: nothing an import carries is from the 1900s.
  if (yearWasTwoDigit) year += 2000;
  if (year < 1900 || year > 2200) return null;
  const candidate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (!isValidCalendarDate(candidate)) return null;
  return { date: candidate, assumedMonthFirst };
}

const TRUEISH = new Set(["true", "yes", "y", "1", "certified", "nitrox", "eanx", "enriched air"]);

/**
 * A source column saying the prior system had not verified the card: it lands
 * `pending` rather than verified (ADR 20260724-import-verified-cards).
 */
const NOT_VERIFIED = new Set([
  "false",
  "no",
  "n",
  "0",
  "unverified",
  "not verified",
  "unconfirmed",
  "pending",
  "pending review",
  "awaiting verification",
  "claimed",
  "expired",
  "lapsed",
  "rejected",
]);

export function saysNotVerified(raw: string | undefined): boolean {
  return NOT_VERIFIED.has((raw ?? "").trim().toLowerCase());
}

export function isTrueish(raw: string | undefined): boolean {
  return TRUEISH.has((raw ?? "").trim().toLowerCase());
}

/** A card number we will key a unique index on, or null so the caller declines it with a reason. */
export function cardNumber(value: string | null): string | null {
  if (!value) return null;
  if (value.length < MIN_CARD_NUMBER_LENGTH || value.length > MAX_CARD_NUMBER_LENGTH) return null;
  return value;
}
