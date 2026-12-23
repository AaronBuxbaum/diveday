import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import type { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import { foldText } from "./wording";

type CertificationAgency = (typeof CERTIFICATION_AGENCIES)[number];

/**
 * **Reading an agency's lookup page, and deciding whether it certifies a card.**
 *
 * The DiveDay browser extension (`extension/`, H-20261008-cert-check-extension, ADR
 * 20261008-cert-check-extension) runs in the staffer's own browser. It opens
 * the agency's public lookup page (`src/features/certifications/agency-verification.ts`), fills in
 * the diver's details, and hands back the text of the page that comes back.
 * Nothing in the extension decides anything: it carries words. This module is
 * where those words become a verdict, on the server, under tests.
 *
 * A **match** certifies the card without a second tap (H-20261008-cert-check-extension:
 * "auto"). That makes this the gate, so it is narrow on purpose:
 *
 * - The diver's first and last names sit on one line, in that order or as
 *   "Last, First", and the record that follows that line carries both the
 *   claimed level in that agency's own wording and the birth date or card
 *   number the lookup was typed with. Two people with one name are told apart
 *   by that, and a level from the next row is never read as theirs. A level
 *   named in the site's menus is nowhere near either. A name split over two
 *   adjacent labelled lines ("First name: Lena" over "Last name: Ortiz") is
 *   read as one name line (`splitName`), and nothing looser is.
 * - A birth date written all in numbers with the day and month both 12 or
 *   under is read in the agency's own order only (`dates`), so a transposed
 *   date is another diver's, never this one's.
 * - Words are compared whole, accent-free and case-free: "Ann" never matches
 *   "Joann", and "Zoë" matches "Zoe".
 * - A record that also says junior, referral, student, supervised, online,
 *   restricted and the like is never a match, and says so (`limited_card`).
 *   Those are limited or unfinished ratings. On a public lookup so is one
 *   that names a trainer's title (instructor, divemaster, leader): a staffer
 *   reads which row is whose.
 * - Divemaster and instructor never match, and are never checked
 *   (`isAgencyCheckableLevel`). Their names turn up in result rows as the
 *   *trainer's* title, and a professional rating is checked through the
 *   agency's own professional lookup, not this one.
 * - A higher rung on the diver's own record matches a lower claim, as it is
 *   only issued over it ("Rescue Diver" certifies Open Water), by the agency's
 *   level wording, never a card name. A lower one never matches a higher claim.
 * - **PADI DiveChek** (signed in, H-20261014-padi-divechek) is narrower still, below
 *   (`ONE_RECORD_ONLY`): one diver, a record that ends at the first line that
 *   could be someone else's, the birth date before the level, and the card
 *   number too when the card has one.
 *
 * Everything short of a match leaves the card exactly as it was. "No record"
 * is never a failed check: CMAS says a missing result does not mean an invalid
 * card, and SDI says records from 2009 or earlier may be missing.
 */

/**
 * The agencies the extension checks, what each lookup form needs, and the
 * order the agency's page writes an all-numeric date in (`mdy` 04/12/1990,
 * `dmy` 12.04.1990), which settles a date whose day and month are both 12 or
 * under. One order per agency: a page that wrote the other one would read as
 * another birth date, which certifies nothing.
 *
 * `numbersTheDiver` says whether the agency gives the diver one number that
 * every card they hold carries (the glossary's **C-card**), so a card the
 * page lists may borrow the checked card's number. SDI and CMAS number each
 * card: a listed card there takes the number printed on its own line, or none
 * and the card sighting (`agencyListedCards`).
 */
export const AGENCY_CHECKS = {
  // Filled for the staffer on SSI's own page, never searched or judged here:
  // the staffer accepts SSI's terms, reads its answer and marks the card
  // (ADR 20261008-cert-check-extension, the SSI amendment).
  ssi: { needs: "manual", dates: "dmy", numbersTheDiver: true },
  // First name, last name, birth date.
  naui: { needs: "birth_date", dates: "mdy", numbersTheDiver: true },
  sdi: { needs: "birth_date", dates: "mdy", numbersTheDiver: false },
  // TDI is SDI's technical side: the same search, and the same page.
  tdi: { needs: "birth_date", dates: "mdy", numbersTheDiver: false },
  // The number after the "#".
  gue: { needs: "card_number", dates: "mdy", numbersTheDiver: true },
  // A CMAS code, or names and birth date.
  cmas: { needs: "card_number_or_birth_date", dates: "dmy", numbersTheDiver: false },
  // DiveChek, on the PADI Pros' Site behind the shop's own sign-in: first
  // name, last name, birth date. A best guess until tested on the real page.
  padi: { needs: "birth_date", dates: "mdy", numbersTheDiver: true },
} as const satisfies Partial<
  Record<
    CertificationAgency,
    {
      needs: "card_number" | "birth_date" | "card_number_or_birth_date" | "manual";
      dates: "mdy" | "dmy";
      numbersTheDiver: boolean;
    }
  >
>;

export type CheckableAgency = keyof typeof AGENCY_CHECKS;

export function isCheckableAgency(agency: string): agency is CheckableAgency {
  return Object.hasOwn(AGENCY_CHECKS, agency);
}

/** An agency whose lookup page DiveDay reads and judges: every checkable agency but SSI. */
export type JudgedAgency = Exclude<CheckableAgency, "ssi">;

export function isJudgedAgency(agency: string): agency is JudgedAgency {
  return isCheckableAgency(agency) && AGENCY_CHECKS[agency].needs !== "manual";
}

/**
 * Whether this shop is offered the extension's check for this agency. PADI's
 * checks (DiveChek here, eLearning in `elearning-check.ts`) run in a staffer's
 * browser signed in under the shop's own PADI membership, behind the shop's
 * own switch (`shops.padi_checks_enabled`, H-20261014-padi-divechek), on for a new shop.
 * Off, a PADI card keeps its "(member sign-in)" link and nothing
 * offers or accepts a check.
 */
export function agencyCheckOffered(agency: string, shop: { padiChecksEnabled: boolean }): boolean {
  // A course's agency is free text: "PADI" and " padi " are PADI.
  return foldText(agency) !== "padi" || shop.padiChecksEnabled;
}

/**
 * Whether a card at this level is one the extension checks. Divemaster and
 * instructor are not, at any agency: a professional rating is looked up on the
 * agency's professional tool, so a pending pro card keeps its link.
 */
export function isAgencyCheckableLevel(level: CertificationLevel): boolean {
  return level !== "divemaster" && level !== "instructor";
}

/** What the extension is asked to look up. Field names are the wire format. */
export type AgencyCheckQuery = {
  agency: CheckableAgency;
  firstName: string;
  lastName: string;
  /** `YYYY-MM-DD`, when the diver's record has one. */
  birthDate: string | null;
  cardNumber: string | null;
};

/**
 * The lookup for one card, or null when this agency cannot be checked or the
 * record lacks what its form asks for. A name with one word has no last name
 * to type, so it is not checked either.
 */
export function agencyCheckQuery(input: {
  agency: CertificationAgency;
  fullName: string;
  dateOfBirth: string | null;
  identifier: string | null;
}): AgencyCheckQuery | null {
  return agencyCheckLookup(input).query;
}

/**
 * What the record lacks for this agency's form: a birth date, or a card
 * number. Said beside the card instead of a check button, so a card with no
 * button says why (extension-certs-11).
 */
export type AgencyCheckMissing = "birth_date" | "card_number";

/**
 * The lookup for one card, or why there is none: `missing` when the record
 * lacks what the agency's form asks for, null when the agency or the name
 * cannot be checked at all.
 */
export function agencyCheckLookup(input: {
  agency: CertificationAgency;
  fullName: string;
  dateOfBirth: string | null;
  identifier: string | null;
}): { query: AgencyCheckQuery | null; missing: AgencyCheckMissing | null } {
  const none = { query: null, missing: null };
  if (!isCheckableAgency(input.agency)) return none;
  const needs = AGENCY_CHECKS[input.agency].needs;
  const names = splitFullName(input.fullName);
  if (!names || (!names.lastName && needs !== "manual")) return none;
  const cardNumber = input.identifier?.trim() || null;
  const birthDate =
    input.dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(input.dateOfBirth) ? input.dateOfBirth : null;
  if (needs === "card_number" && !cardNumber) return { query: null, missing: "card_number" };
  if (needs === "birth_date" && !birthDate) return { query: null, missing: "birth_date" };
  if (needs === "card_number_or_birth_date" && !cardNumber && !birthDate) {
    return { query: null, missing: "birth_date" };
  }
  // The query crosses to the extension and is typed into a third party's page,
  // so it carries only what this agency's form asks for. SSI's manual form
  // takes the known birth date; a number lookup gets no birth date. The
  // server re-derives the query to judge the page, so nothing is lost there.
  return {
    query: {
      agency: input.agency,
      ...names,
      birthDate: needs === "card_number" ? null : birthDate,
      cardNumber: needs === "birth_date" || needs === "manual" ? null : cardNumber,
    },
    missing: null,
  };
}

export function declaredCardLookup(
  input: Omit<Parameters<typeof agencyCheckLookup>[0], "identifier">,
): ReturnType<typeof agencyCheckLookup> {
  const { agency } = input;
  if (!isJudgedAgency(agency) || AGENCY_CHECKS[agency].needs === "card_number") {
    return { query: null, missing: null };
  }
  return agencyCheckLookup({ ...input, identifier: null });
}

/**
 * A full name as a lookup form's two boxes: the first word, and the last.
 * Null for no name at all; a one-word name has an empty last name.
 */
function splitFullName(fullName: string): { firstName: string; lastName: string } | null {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const [firstName, ...rest] = words;
  if (firstName === undefined) return null;
  return { firstName, lastName: rest.at(-1) ?? "" };
}

/**
 * **The second way to read a name of three or more words**: everything after
 * the first word as the family name, so "María García López" is searched as
 * García López and "Ana de la Cruz" as de la Cruz. Null for a name of two
 * words or fewer, whose one split is the only one. Tried once, by itself,
 * when the first split comes back with nobody by that name.
 */
export function alternateNameSplit(
  fullName: string,
): { firstName: string; lastName: string } | null {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const [firstName, ...rest] = words;
  if (firstName === undefined || rest.length < 2) return null;
  return { firstName, lastName: rest.join(" ") };
}

/** Longest a name box typed by the staffer may be, as the extension's own check. */
const NAME_OVERRIDE_MAX_LENGTH = 100;

/**
 * A name the staffer typed for "Try another spelling", or null when it is not
 * one: both boxes filled, neither longer than a lookup box takes.
 */
export function nameOverride(
  firstName: unknown,
  lastName: unknown,
): { firstName: string; lastName: string } | null {
  if (typeof firstName !== "string" || typeof lastName !== "string") return null;
  const first = firstName.replace(/\s+/g, " ").trim();
  const last = lastName.replace(/\s+/g, " ").trim();
  if (!first || !last) return null;
  if (first.length > NAME_OVERRIDE_MAX_LENGTH || last.length > NAME_OVERRIDE_MAX_LENGTH) {
    return null;
  }
  return { firstName: first, lastName: last };
}
