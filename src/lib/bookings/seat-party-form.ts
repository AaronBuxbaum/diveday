import { isPlausibleDateOfBirth } from "@/lib/people/age";
import { diverEmailSchema, diverPhoneSchema } from "@/lib/people/person-fields";
import { isOneOf } from "@/lib/platform/is-one-of";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { PARTICIPANT_TYPES, type ParticipantType } from "./participant-types";

/**
 * **The new-diver form's party rows**: the field names the
 * client rows post and the action reads back, kept out of both so neither
 * spells them alone.
 */

/** The form's name for `KeepTypedOnRefusal`, so a refused party comes back typed. */
export const PARTY_FORM = "seat-party";

/** The most people one new-diver form seats: the first person and seven more. */
export const PARTY_MAX = 8;

/** Row 0 is the form's own first person, whose name, email and phone are the form's fields. */
export const PARTY_FIRST_ROW = 0;

/** What the on-file choice posts for "New person"; otherwise it posts the record's id. */
export const PARTY_NEW_PERSON = "new";

const PARTY_MEMBER_FIELDS = ["name", "email", "phone", "minor", "dob", "type", "match"] as const;
export type PartyMemberField = (typeof PARTY_MEMBER_FIELDS)[number];

/**
 * A party row's field: `member-<n>-name`, `-email` and `-phone` (each
 * optional, so the person gets their own link), `-minor` ("Under 18"), `-dob`
 * (the date of birth asked beside it), `-type` ("Coming as") or `-match` (the
 * on-file choice: a record's id, or {@link PARTY_NEW_PERSON}).
 */
export function partyMemberField(row: number, field: PartyMemberField): string {
  return `member-${row}-${field}`;
}

/** Facts a row and the first person both carry. */
type PartyMemberFacts = {
  minor: boolean;
  /** Only beside a ticked "Under 18". */
  dateOfBirth?: string;
  /** The on-file choice, when the form came back asking for one. */
  match?: string;
};

/** A party row as posted. `row` is its number on the form, which a refusal names. */
type PartyRow = PartyMemberFacts & {
  row: number;
  fullName: string;
  /** Their own address, when the staffer typed one; a name alone still seats them. */
  email?: string;
  /** Their own number, when typed: the ready link then goes to it by text. */
  phone?: string;
  participantType: ParticipantType;
};

export type SeatParty = {
  /**
   * The first person's own facts (row 0). Their "Coming as" is not read here:
   * the form posts it as the plain `participantType` field the single add
   * already uses (`newDiverSchema`), and an absent one reads as a diver, the
   * stricter default. A stray `member-0-type` is ignored.
   */
  first: PartyMemberFacts;
  rows: PartyRow[];
  /**
   * Something the form could not have sent: more rows than it allows, an
   * unknown type, a date that is not a plausible birth date, an address that is
   * not one, a number too long to be one, or a choice that is neither "new"
   * nor an id. The action refuses the whole form rather than
   * seat a party with somebody quietly left off (security review N5).
   */
  invalid: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Raw = Partial<Record<PartyMemberField, string>>;

function facts(raw: Raw): { facts: PartyMemberFacts; invalid: boolean } {
  const minor = raw.minor === "true";
  const dob = raw.dob?.trim() || undefined;
  const match = raw.match?.trim() || undefined;
  const dobInvalid =
    minor && dob !== undefined && !(isValidCalendarDate(dob) && isPlausibleDateOfBirth(dob));
  const matchInvalid = match !== undefined && match !== PARTY_NEW_PERSON && !UUID.test(match);
  const out: PartyMemberFacts = { minor };
  if (minor && dob && !dobInvalid) out.dateOfBirth = dob;
  if (match && !matchInvalid) out.match = match;
  return { facts: out, invalid: dobInvalid || matchInvalid };
}

/**
 * The party a form posted: the first person's own facts (row 0) and the rows
 * after it, in row order, without the empty ones. Reads only field names the
 * client could have written.
 */
export function readParty(entries: Iterable<[string, FormDataEntryValue]>): SeatParty {
  const byRow = new Map<number, Raw>();
  for (const [name, value] of entries) {
    const match = /^member-(\d{1,4})-([a-z]+)$/.exec(name);
    const field = match?.[2];
    if (!match || !isOneOf(PARTY_MEMBER_FIELDS, field) || typeof value !== "string") continue;
    const row = Number(match[1]);
    const current = byRow.get(row) ?? {};
    current[field] = value;
    byRow.set(row, current);
  }
  let invalid = false;
  const first = facts(byRow.get(PARTY_FIRST_ROW) ?? {});
  invalid ||= first.invalid;
  const rows: PartyRow[] = [];
  for (const [row, raw] of [...byRow.entries()].sort(([a], [b]) => a - b)) {
    if (row === PARTY_FIRST_ROW) continue;
    const fullName = raw.name?.trim() ?? "";
    if (!fullName) continue;
    const read = facts(raw);
    const type = raw.type?.trim() || undefined;
    const typeInvalid = type !== undefined && !isOneOf(PARTICIPANT_TYPES, type);
    const email = raw.email?.trim() || undefined;
    const emailInvalid = email !== undefined && !diverEmailSchema.safeParse(email).success;
    const phone = raw.phone?.trim() || undefined;
    const phoneInvalid = phone !== undefined && !diverPhoneSchema.safeParse(phone).success;
    invalid ||= read.invalid || typeInvalid || emailInvalid || phoneInvalid;
    rows.push({
      row,
      fullName,
      ...(email && !emailInvalid ? { email } : {}),
      ...(phone && !phoneInvalid ? { phone } : {}),
      ...read.facts,
      participantType: isOneOf(PARTICIPANT_TYPES, type) ? type : "diver",
    });
  }
  if (rows.length > PARTY_MAX - 1) invalid = true;
  return { first: first.facts, rows, invalid };
}
