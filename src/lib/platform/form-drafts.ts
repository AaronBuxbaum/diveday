import type { StaffMessageKey } from "@/i18n/staff-messages";
import { isOneOf } from "@/lib/platform/is-one-of";
import { DAY_MS } from "@/lib/time/clock";

/**
 * Nothing you typed is lost (ADR 20260906-before-you-ask): which staff forms keep a draft, for
 * how long, and which fields never go in one.
 */
const FORM_DRAFT_KINDS = ["add_departure", "new_diver", "took_a_call"] as const;
export type FormDraftKind = (typeof FORM_DRAFT_KINDS)[number];

/** Where a kept draft is picked back up below `/shop/<shopSlug>`; keyed by the union so a new kind must answer. */
export const FORM_DRAFT_RESUME_SUFFIX: Record<FormDraftKind, string> = {
  add_departure: "/schedule/board?add=1",
  new_diver: "/divers?add=1",
  took_a_call: "?call=1#call",
};

export const FORM_DRAFT_LABEL_KEYS: Record<FormDraftKind, StaffMessageKey> = {
  add_departure: "today.unfinished.addDeparture",
  new_diver: "today.unfinished.newDiver",
  took_a_call: "today.unfinished.tookACall",
};

export function isFormDraftKind(value: unknown): value is FormDraftKind {
  return isOneOf(FORM_DRAFT_KINDS, value);
}

export const FORM_DRAFT_TTL_MS = DAY_MS;

export const FORM_DRAFT_FIELD_MAX = 4_000;
const FORM_DRAFT_FIELDS_MAX = 80;

/** Never drafted: payment, medical, secrets and tokens; a draft is a plain readable row. */
const NEVER_DRAFTED =
  /card|cvc|cvv|expir|iban|routing|account[_-]?number|medical|questionnaire|password|token|secret|otp/i;

export type DraftFieldPolicy = "boat-paper-dates";
const BOAT_PAPER_DATE_FIELDS = new Set([
  "coiExpiresOn",
  "registrationExpiresOn",
  "insuranceExpiresOn",
]);

const MACHINERY = /^(holdKind|surface|csrf|_)/;

export function isDraftableField(name: string, policy?: DraftFieldPolicy): boolean {
  if (name.length === 0 || MACHINERY.test(name)) return false;
  if (!NEVER_DRAFTED.test(name)) return true;
  return policy === "boat-paper-dates" && BOAT_PAPER_DATE_FIELDS.has(name);
}

export type DraftFields = Record<string, string>;

/**
 * The draftable subset: named, text-valued, not on the never-list, bounded. A checkbox group's
 * values are space-joined, which is why they are ids and never prose.
 */
export function draftableFields(
  entries: Iterable<[string, string]>,
  policy?: DraftFieldPolicy,
): DraftFields {
  const out: DraftFields = {};
  let count = 0;
  for (const [name, value] of entries) {
    if (!isDraftableField(name, policy)) continue;
    if (value.length > FORM_DRAFT_FIELD_MAX) continue;
    if (name in out) {
      out[name] = `${out[name]} ${value}`;
      continue;
    }
    if (count >= FORM_DRAFT_FIELDS_MAX) break;
    out[name] = value;
    count += 1;
  }
  return out;
}

export function draftHasContent(fields: DraftFields): boolean {
  return Object.values(fields).some((value) => value.trim().length > 0);
}

export function draftIsFresh(savedAt: Date, now: Date, ttlMs = FORM_DRAFT_TTL_MS): boolean {
  return now.getTime() - savedAt.getTime() < ttlMs;
}
