import type { DiveSpecialty } from "@/db/schema";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import type { JudgedAgency } from "./query";

/**
 * Each agency's own words for each level it can certify here, before folding.
 * A level missing from an agency's row can never match for that agency.
 * Divemaster and instructor are absent everywhere on purpose (see above).
 * PADI's wording, at any level, is also what keeps a DiveChek record open
 * (`ONE_RECORD_ONLY`).
 */
const SDI_LEVEL_WORDING: Partial<Record<CertificationLevel, readonly string[]>> = {
  open_water: ["Open Water Scuba Diver", "Open Water Diver"],
  advanced_open_water: ["Advanced Adventure Diver", "Advanced Diver"],
  rescue: ["Rescue Diver"],
};

export const LEVEL_WORDING: Record<
  JudgedAgency,
  Partial<Record<CertificationLevel, readonly string[]>>
> = {
  naui: {
    open_water: ["Scuba Diver", "Open Water Diver"],
    advanced_open_water: ["Advanced Scuba Diver", "Advanced Open Water Diver"],
    rescue: ["Rescue Scuba Diver", "Rescue Diver"],
  },
  sdi: SDI_LEVEL_WORDING,
  // SDI's search lists a diver's SDI and TDI cards together.
  tdi: SDI_LEVEL_WORDING,
  // "Rec 1" alone is too short to trust: it is also inside "Rec 1 Instructor".
  gue: {
    open_water: ["Recreational Diver 1"],
  },
  cmas: {
    open_water: ["One Star Diver", "1 Star Diver", "1-Star Diver"],
    advanced_open_water: ["Two Star Diver", "2 Star Diver", "2-Star Diver"],
  },
  // "Scuba Diver" alone is PADI's lesser rating, never Open Water.
  padi: {
    open_water: ["Open Water Diver"],
    advanced_open_water: ["Advanced Open Water Diver"],
    rescue: ["Rescue Diver"],
  },
};

/**
 * **The other cards an agency's page may list for this diver**, in that
 * agency's own words, mapped to DiveDay's own card kinds: nitrox and the
 * specialties a site or trip can require (`dive_specialty`). A closed table:
 * wording that is not here is ignored, never guessed, so a "Tec Deep Diver",
 * an "Advanced Nitrox Diver" or a "Deep Diver Specialty Instructor" is not
 * read as the recreational card it contains (`agencyListedCards`). An agency
 * missing a kind is never offered it. GUE lists no nitrox card of its own: its
 * enriched air comes bundled in the level card (`BUNDLED_NITROX`).
 *
 * Levels are not here: a level card's number is unique per agency at a shop,
 * so a second level card cannot be filed beside the one just checked.
 */
export type AgencyListedKind = "nitrox" | DiveSpecialty;

const SDI_LISTED_CARD_WORDING: Partial<Record<AgencyListedKind, readonly string[]>> = {
  nitrox: ["Computer Nitrox Diver"],
  deep: ["Deep Diver"],
  wreck: ["Wreck Diver"],
  night: ["Night / Limited Visibility Diver"],
  drysuit: ["Drysuit Diver", "Dry Suit Diver"],
};

export const LISTED_CARD_WORDING: Record<
  JudgedAgency,
  Partial<Record<AgencyListedKind, readonly string[]>>
> = {
  // "Wreck Penetration" is a technical card and is not here.
  naui: {
    nitrox: ["Enriched Air Nitrox Diver", "Enriched Air Nitrox (EANx) Diver"],
    deep: ["Deep Diver"],
    wreck: ["Wreck Diver", "Wreck Diver (External Survey)"],
    night: ["Night Diver"],
    drysuit: ["Dry Suit Diver"],
  },
  sdi: SDI_LISTED_CARD_WORDING,
  tdi: SDI_LISTED_CARD_WORDING,
  gue: {},
  cmas: {
    nitrox: ["Nitrox Diver"],
  },
  padi: {
    nitrox: ["Enriched Air Diver"],
    deep: ["Deep Diver"],
    wreck: ["Wreck Diver"],
    night: ["Night Diver"],
    drysuit: ["Dry Suit Diver", "Drysuit Diver"],
    cavern: ["Cavern Diver"],
  },
};

/**
 * **A level card that certifies enriched air with it.** GUE's Recreational
 * Diver 1 includes nitrox, so the page's own level line offers a nitrox card,
 * and borrowing the level card's number is right: it is the only number the
 * diver holds for it (the ledger's unique indexes are keyed per kind, and
 * `cards_nitrox_shop_agency_identifier_unique` says why that is no collision).
 */
export const BUNDLED_NITROX: Partial<Record<JudgedAgency, readonly string[]>> = {
  gue: ["Recreational Diver 1"],
};

/**
 * Agencies that may write "Specialty" after a specialty's name ("Deep Diver
 * Specialty"). The word is read as part of the name, so "Deep Diver Specialty
 * Instructor" is still a professional rating.
 */
export const SPECIALTY_SUFFIX: ReadonlySet<JudgedAgency> = new Set(["padi"]);

/**
 * **Recreational cards a record may list that DiveDay holds no kind for, and
 * that say nothing about whose record it is.** A line made of one of these,
 * its dates and its numbers neither offers a card nor ends the record, so a
 * diver's Perfect Buoyancy does not hide the Deep card listed under it.
 * Anything else still ends the record: a technical or professional rating, or
 * a word nobody explained. Each agency's own words; a closed list, like the
 * table above.
 */
const SDI_PASS_OVER_WORDING = [
  "Scuba Diver",
  "Underwater Navigation",
  "Boat Diver",
  "Drift Diver",
  "Skin Diver",
] as const;

export const PASS_OVER_WORDING: Record<JudgedAgency, readonly string[]> = {
  naui: ["Skin Diver", "Underwater Navigation", "Boat Diver", "Drift Diver"],
  sdi: SDI_PASS_OVER_WORDING,
  tdi: SDI_PASS_OVER_WORDING,
  gue: [],
  cmas: [],
  padi: [
    "Scuba Diver",
    "Adventure Diver",
    "Peak Performance Buoyancy",
    "Underwater Navigator",
    "Boat Diver",
    "Drift Diver",
    "Fish Identification",
    "AWARE Fish Identification",
    "Skin Diver",
  ],
};

/**
 * Agencies whose page must show exactly one diver. PADI's DiveChek is searched
 * with the shop's own sign-in and its result shape is a guess, so it is
 * read narrower than a public lookup:
 *
 * - **One diver, however many rows.** DiveChek may list one row per
 *   certification, so records are grouped by the birth date each carries:
 *   rows sharing the typed birth date are one diver's cards. A record naming
 *   the diver with another birth date is another diver, and two divers, or a
 *   line saying "2 divers" or more, is a list a staffer reads.
 * - **A record ends at the first line that could be someone else's**: a line
 *   naming the diver again, a line with neither a digit nor a rating's words
 *   (another diver's bare name), or a line carrying a date that is not the
 *   birth date and no rating's words (another diver's name and birth date).
 *   Never more than {@link RECORD_LINES} lines under the name. The extension
 *   hands back each such record ended exactly here (`excerptAroundName` in
 *   `extension/excerpt.js`, reading {@link DIVECHEK_RECORD}), every other line
 *   only as its words saying why or how many, with a "…" line, empty once
 *   folded, between lines that were not neighbors.
 * - **The birth date comes before the level**: on the name line or the line
 *   under it, and the level on that line or below.
 * - **The card number too**, when the card has one on file.
 * - **A trainer's title is not limiting** (a DiveChek row names the
 *   instructor who certified the card), and "Junior <level>" is the level for
 *   a diver 15 or older on the day of the check: PADI's junior ratings become
 *   the full rating at 15. Under 15 it is `junior_under_15`.
 */
export const ONE_RECORD_ONLY: ReadonlySet<JudgedAgency> = new Set(["padi"]);

/**
 * A page saying it found more than one diver: "2 divers found". Only divers:
 * DiveChek may list one row per certification, so "3 results" or "3 records"
 * can be one diver's cards.
 */
export const SEVERAL_DIVERS = /(^| )([2-9]|[1-9]\d+) divers?( |$)/;

/** Words that make a line a limited or unfinished rating, never a match. */
export const LIMITING_WORDS = [
  // Limited, unfinished or lapsed ratings. "Jr" is PADI's short Junior.
  "junior",
  "jr",
  "referral",
  "student",
  "trainee",
  "in training",
  "in progress",
  "incomplete",
  "supervised",
  "passport",
  "pending",
  "revoked",
  "suspended",
  "expired",
  "restricted",
  "limited",
  "provisional",
  "conditional",
  "invalid",
  "void",
  "cancelled",
  "canceled",
  "withdrawn",
  "inactive",
  "elearning",
  "online",
  "academic",
  // Try-dives.
  "discover",
  "try",
  "experience",
  "intro",
] as const;

/**
 * A trainer's title in a public lookup's row: whose rating is whose is a
 * person's call. Not limiting on DiveChek, whose rows name the instructor.
 */
export const TRAINER_WORDS = [
  "instructor",
  "divemaster",
  "leader",
  "assistant",
  "trainer",
] as const;

/** How the agency's page says it found nobody. */
export const NO_RECORD_WORDS = [
  "no results",
  "no result found",
  "no records",
  "no record found",
  // NAUI's own wording.
  "no record was found",
  "no certifications found",
  "no certification found",
  "no matching",
  "no diver found",
  "0 results",
  "could not find",
  "unable to find",
] as const;

/**
 * **An agency's own page furniture around its results**, which is never part
 * of a diver's record: a record ends at a line that starts with one of these.
 * Each is the live page's own text, held by the fixtures in
 * `src/test/substrate-fixtures/lib/__fixtures__/agency-pages.ts`. Without it SDI's note under every
 * result, "…might not show up in this online search", read as a limiting word
 * in the record above it, and GUE's footer link "Instructor" as a trainer's
 * title, so neither page could ever match. A closed list, read only at the
 * start of a line, because ending a record early can hide a limit written
 * below the furniture: the furniture's own line is still read for a limiting
 * word ("Request Certification (pending)"), and a line that only mentions the
 * furniture after a rating ("Pending — Request Certification") is the record's.
 */
export const PAGE_FURNITURE_WORDS = [
  // SDI, under the results.
  "don t see your certification",
  "request certification",
  // NAUI.
  "please review search information",
  "replacement card request form",
  // GUE's footer.
  "find your gue",
  // CMAS.
  "cookie notice",
] as const;

/**
 * Search controls a record ends at when one is a whole line by itself:
 * CMAS's "Manual Search", SDI's "Search", GUE's "Verify another card" and
 * "Back to search", DiveChek's "Run Report". A search echoed back above its
 * results is not the diver's record.
 */
export const SEARCH_CONTROL_LINES = [
  "manual search",
  "search",
  "verify another card",
  "back to search",
  "run report",
  "results",
] as const;

/**
 * Lines under the diver's name line that can belong to their record. The
 * extension's DiveChek excerpt ends a record at the same line
 * ({@link DIVECHEK_RECORD}).
 */
export const RECORD_LINES = 4;
/** The most of the agency's words kept as evidence on the card. */
export const EVIDENCE_MAX_LENGTH = 280;
/** The most page text the server reads. A results page is far smaller. */
export const PAGE_TEXT_MAX_LENGTH = 50_000;

/** Lower case, no accents, every run of punctuation and space one space. */
export function foldText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}&]+/gu, " ")
    .trim();
}

export function hasWords(foldedLine: string, foldedPhrase: string): boolean {
  return foldedPhrase.length > 0 && ` ${foldedLine} `.includes(` ${foldedPhrase} `);
}
