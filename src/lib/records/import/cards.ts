import type { DiveSpecialty } from "@/db/schema";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { IMPORT_AGENCIES, type ImportAgency, type ImportLevel } from "./fields";

/**
 * Read the agency a cell names, or `other` when it names none we know.
 *
 * **Whole tokens, never substrings.** The agency codes are three and four
 * letters, and this column's header aliases include the bare "agency" — which
 * in a rival's *bookings* export routinely means the travel agency or booking
 * source ("Guest", "Guest Booking", "Direct Guest"), and on a European roster
 * can be the national federation that issues the card ("Ligue Francophone", the
 * Belgian CMAS body). Every one of those contains `gue`. A substring match read
 * them as GUE cards: an unrecognized cell became a *wrongly* recognized one,
 * and the `agency_unrecognized` issue that would have told the shop was never
 * raised. The agency is what a staffer acts on — they look the card number up
 * in the issuing agency's own portal
 * (docs/architecture/decisions/20260721-manual-certification.md) — and it prints
 * on the incident-ready export handed to authorities, so a confidently wrong
 * label is worse than an honest `other`.
 *
 * Splitting on non-alphanumerics rather than whitespace keeps the real shapes
 * working ("PADI/SSI", "CMAS***", "SDI #4471"); the Unicode classes keep an
 * accented word whole so it cannot be diced into a token it never contained.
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
 * **The spellings of an agency beyond its own code** (issue #2091). Every
 * other agency is spelled by its code, which is one token. `nss_cds` is not: a
 * cell reads "NSS-CDS", "NSS CDS" or "NSSCDS", and the splitter above turns the
 * first two into `nss`, `cds`. Each spelling is a run of whole tokens matched
 * in order, so the rule against reading an agency out of the middle of a word
 * holds for these too. Bare "NSS" is deliberately absent: that is the National
 * Speleological Society, not the section that issues the card.
 *
 * The long names are here because a springs shop's own records often spell
 * the issuer out, and an honest Cavern card filed as "other" is the miss the
 * issue is about.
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

/**
 * Map a free-text certification name to a specialty gate, or null when it names
 * no specialty we gate on. Checked *before* `normalizeLevel` on a shared
 * level/certification column, so "Advanced Wreck Diver" reads as the wreck
 * specialty it is rather than being mistaken for the Advanced Open Water rung
 * by the `/advanced/` rule below.
 */
export function normalizeSpecialty(raw: string | null | undefined): DiveSpecialty | null {
  return specialtiesNamed(raw)[0] ?? null;
}

/**
 * Every specialty a cell names, in a stable order. Scanned across the whole cell
 * rather than a delimiter split, because delimiters are not dependable ("Deep
 * Wreck Diver", "Deep/Wreck", "Deep & Wreck" all name two) — and a multi-value
 * cell is the normal shape of a "Specialties" column, so each one it names
 * becomes its own card. That is safe because the specialties of one diver share
 * one agency number (a PADI number identifies the diver, not the card) and
 * a specialty card is keyed on the specialty as well as the number.
 *
 * Each pattern requires the dive word, not merely the substring: "Deep Blue
 * Club" is a shop's own label, not a depth clearance, and while an extra card
 * would only ever land gate-held, a card nobody earned should not appear at all.
 */
export function specialtiesNamed(raw: string | null | undefined): DiveSpecialty[] {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return [];
  const found: DiveSpecialty[] = [];
  if (/\bdry.?suit\b/.test(value)) found.push("drysuit");
  if (/\bwreck\b/.test(value)) found.push("wreck");
  if (/\bnight\b/.test(value)) found.push("night");
  // Only a cell that names cavern. A cave rating (Intro, Apprentice, Full,
  // GUE Cave 1) is never read as one: which cave card covers a cavern gate is
  // an agency-equivalence call for the staffer holding the card, and leaving
  // it unrecorded refuses at the dock rather than clearing by guess (ADR
  // 20260718-specialty-site-cert-requirements, 2026-10-05 amendment).
  if (/\bcavern\b/.test(value)) found.push("cavern");
  // **Known over-match, deliberately left alone.** PADI's **Deep Adventure
  // Dive** is one of the three adventure dives inside Advanced Open Water — not
  // the Deep *specialty*, which is four dives and a separate card — and it
  // lands here as a Deep specialty card. Since the booking-time trip admission
  // gate clears on a specialty card in *any* state, that mis-read now buys a
  // seat on a Deep-gated charter.
  //
  // It is a warning rather than a fix because the dock still holds: an imported
  // specialty card is `verified` but does not clear its gate until a staffer
  // makes the card-sighting attestation (H-20260725-owner-asked-move-rows/H-20260725-two-findings-dive-domain), so the diver is blocked on
  // the manifest and the staffer is asked to look at the actual card — which is
  // exactly where "Deep Adventure Dive" is caught. Narrowing the pattern here
  // would instead drop real Deep specialty cells whose wording we cannot
  // enumerate. Revisit if admission ever tightens to require a confirmed card.
  if (/\bdeep\b/.test(value)) found.push("deep");
  return found;
}

/**
 * A technical, mixed-gas, or overhead-environment rating. DiveDay's ladder is the
 * recreational one (`certification_level`), and none of these are rungs on it —
 * so they import as nothing, with a reason, rather than being bent onto the
 * nearest-looking rung.
 *
 * This exists because `normalizeLevel`'s bare `/advanced/` rule read **TDI
 * Advanced Nitrox** — a decompression-adjacent gas certification — as *Advanced
 * Open Water*, and a ladder card clears its gate on `status` alone. That silently
 * promoted a technical diver's gas ticket into a verified recreational clearance
 * two rungs above Open Water (`dive-domain-expert` review). Anything here is
 * declined and named in the preview, which is the honest outcome: DiveDay does
 * not model these, so a shop that gates on one enters it by hand.
 *
 * **`dpv` is deliberately not here.** A Diver Propulsion Vehicle card is an
 * ordinary recreational specialty, and calling it technical is wrong about the
 * diver's training in exactly the way this list protects Sidemount and
 * Photography from — a shop owner who reads "technical rating" beside their
 * scooter card quietly concludes the software does not know diving. The outcome
 * is identical either way (nothing imports), so this is credibility rather than
 * safety, and `dpv` still does its real job in `DISCIPLINE_QUALIFIER` below.
 * Cave DPV exists, and a cave DPV card's cell nearly always carries "cave" too,
 * which this list still catches (`dive-domain-expert` review, issue #689).
 *
 * `cave` stays, and that judgement is the one that review upheld rather than
 * reversed — see ADR 20260718-specialty-site-cert-requirements' 2026-08-22
 * amendment. `cavern` left this list when it became a gateable specialty
 * (2026-10-05 amendment): a Cavern card imports as one (`specialtiesNamed`).
 */
const TECHNICAL_CERT =
  /\btrimix\b|\bhelitrox\b|\brebreather\b|\bccr\b|\bscr\b|\bcave\b|\bmine\b|decompression|\bdeco\b|\btec\b|\btech\b|technical|extended range|mixed gas|gas blender|hypoxic|normoxic|advanced nitrox|\bsump\b/;

/**
 * Words naming a *discipline* rather than a rung. When one is present, "advanced"
 * is qualifying that discipline (Advanced Nitrox, Advanced Sidemount, Advanced
 * Wreck) and is not the Advanced Open Water rung. Kept separate from
 * `TECHNICAL_CERT`: a PADI Sidemount or Advanced Photography card is perfectly
 * recreational, it just isn't a rung either, so it falls through to the ordinary
 * "isn't a level we gate on" note instead of being called technical.
 */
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
  // Never bend a technical rating onto the recreational ladder. First, because a
  // ladder card clears its gate on `status` alone, so a mistake here is a
  // clearance nobody granted.
  if (TECHNICAL_CERT.test(value)) return null;
  // Order matters: "advanced open water" contains "open water".
  // An Assistant Instructor is a professional below instructor: never the
  // instructor rung, which would clear an instructor-led gate nobody granted.
  // The divemaster rung is the highest one the card proves (dive-domain review).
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

/**
 * The widest a card number may be. Matches the hand-entry form's own bound
 * (`src/app/shop/[shopSlug]/divers/[personId]/card-actions.ts`), which the bulk path
 * had no equivalent of: the unique indexes are btrees over `lower(identifier)`,
 * and one 2,000-character cell (the only cap that used to apply) overflows a
 * btree tuple and aborts the whole import with an opaque database error
 * (`security-reviewer` finding). Bounded here so the row is skipped with a
 * reason instead.
 */
const MIN_CARD_NUMBER_LENGTH = 2;
const MAX_CARD_NUMBER_LENGTH = 120;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A date off an import row (a prior visit, an incident), read from the formats
 * real exports actually emit — not ISO alone. EVE runs on a US-locale Windows box and
 * a spreadsheet writes whatever the machine's locale says, so `05/04/2030` and
 * `4-May-2030` are the common cases and ISO is the lucky one.
 *
 * Ambiguity is resolved, never guessed at silently: `05/04/2030` is read as
 * month-first (US), which is what the systems in the guides emit, and a
 * day-first file's dates land on the wrong day only when both parts are ≤ 12 —
 * so a value whose first part is > 12 is read day-first instead. Callers report
 * which reading they used.
 *
 * Returns null for anything it cannot read *or* cannot believe: a year outside
 * 1900–2200 is a typo or a sentinel ("9999-12-31" is how a card becomes valid
 * forever), and year 0–99 is additionally unrepresentable in a Postgres `date`.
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
    yearWasTwoDigit = slash[3].length === 2;
  } else if (named || namedFirst) {
    const match = named ?? namedFirst;
    if (!match) return null;
    const monthName = (named ? match[2] : match[1]).slice(0, 3).toLowerCase();
    const index = MONTHS.indexOf(monthName);
    if (index < 0) return null;
    month = index + 1;
    day = Number(named ? match[1] : match[2]);
    year = Number(match[3]);
    yearWasTwoDigit = match[3].length === 2;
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
 * A source column explicitly saying the prior system had *not* verified this
 * card. The whole verified-on-import posture rests on "the shop's own system
 * already checked it" (ADR 20260724-import-verified-cards) — where the file says
 * in as many words that it didn't, that premise is absent, so the card lands
 * `pending` for a staff review instead (`dive-domain-expert` review).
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

/**
 * A card number we are willing to key a unique index on. Out-of-range lengths
 * return null so the caller declines the card with a reason — the same
 * no-number-no-card path — rather than handing Postgres a 2,000-character btree
 * key that aborts the entire import (`security-reviewer` finding).
 */
export function cardNumber(value: string | null): string | null {
  if (!value) return null;
  if (value.length < MIN_CARD_NUMBER_LENGTH || value.length > MAX_CARD_NUMBER_LENGTH) return null;
  return value;
}
