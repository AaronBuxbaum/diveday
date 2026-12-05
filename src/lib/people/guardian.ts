import type { WaiverRecord } from "@/db/schema";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { hasReturned } from "@/lib/trips/trips";
import { isMinorOnDate } from "./age";

/**
 * **A minor's release is signed twice** (ADR 20260907-guardian-co-signature).
 *
 * H-20260730-minimum-age-gate-data shipped the *fact* of a minor — age on the roster, a badge on the
 * manifest — and deliberately left the waiver as one signature, flagged for
 * the H-20260730-jurisdiction-waiver-text-medical, H-20260730-evidence-retention-period-deletion, H-20260724-current-typed-name-explicit legal review rather than forgotten. The owner decided on
 * 2026-09-07 to build the co-signature: when the diver a release is for is
 * under the age of majority on the day they sign, a parent or legal guardian
 * signs the same release, on the same page, with the same typed-consent
 * evidence (`src/lib/waivers/signatures.ts`).
 *
 * Everything here is a pure rule over a record and a signer; the writers in
 * `src/db/waivers/waivers.ts` refuse on it and the readiness engine blocks on it.
 */

/**
 * Who the co-signer is to the diver. A **code**, never free text: it renders
 * on the roster, the manifest and the signature log, and has to arrive in the
 * reader's language (`src/i18n/guardian-labels.ts`), the same reason a dive
 * site's difficulty is a code (ADR 20260813-dive-site-difficulty-is-a-code).
 */
export const GUARDIAN_RELATIONSHIPS = ["parent", "legal_guardian"] as const;
export type GuardianRelationship = (typeof GUARDIAN_RELATIONSHIPS)[number];

export function isGuardianRelationship(value: unknown): value is GuardianRelationship {
  return typeof value === "string" && (GUARDIAN_RELATIONSHIPS as readonly string[]).includes(value);
}

/**
 * What the writers need to know about the person a release is for: their date
 * of birth (null when the shop holds none) and the shop's zone, which is what
 * turns a signing instant into the calendar day the age is measured on.
 */
export type GuardianSigner = {
  dateOfBirth: CalendarDate | null | undefined;
  /**
   * Whoever booked the seat said this diver is under 18
   * (`bookings.minor_declared_at`). Required rather than optional so every
   * caller answers it, never by omission. A reader with no seat in hand (a
   * diver record, a counter rental) answers it with
   * `minorDeclaredOnLiveUpcomingSeat` (issue #2553).
   */
  minorDeclared: boolean;
  timezone: string;
};

/** The guardian half of a release, as a shape the surfaces and writers share. */
export type GuardianSignature = {
  name: string;
  relationship: GuardianRelationship;
};

/**
 * Whether a release signed **on this day** by **this diver** needs a guardian's
 * signature beside it.
 *
 * Fails open on an unknown date of birth, exactly as H-20260724-certification-levels-agency-rules's minimum-age gate
 * does: a diver the shop never asked is treated as an adult, and the day a
 * date is put on file, `guardianSignatureMissing` below turns the release
 * they already signed into a block rather than a silent pass.
 *
 * Two doors cannot reach this blank by default (H-20261007-held-seat-split-into): a held seat split
 * into a new diver (`splitBookingIdentity`) and a stored date emptied on the
 * diver record (`editDiver`, issue #2167) are refused unless the staffer
 * gives a date or says the person is 18 or older (`people.adult_attested_at`).
 * So a blank date here is either nobody's question or a staffer's "adult",
 * and both read as an adult; a date, when one lands, is what is measured.
 * The one exception is a seat its booker marked "Under 18" (`minorDeclared`).
 * That stamp feeds this co-signature and the Minor badge only, never an age gate.
 */
export function guardianSignatureRequired(
  dateOfBirth: CalendarDate | null | undefined,
  signedOn: CalendarDate,
  minorDeclared: boolean,
): boolean {
  // **A date on file decides; with none, the booker's "Under 18" does**
  // (decision of 2026-10-13, after H-20260730-minimum-age-gate-data). The date is the shop's own fact and
  // the only way a staffer corrects a box ticked by mistake. Without one, the
  // fail-open default above used to let a twelve-year-old a parent booked
  // sign their release alone; the box is the parent saying so.
  if (dateOfBirth) return isMinorOnDate(dateOfBirth, signedOn);
  return minorDeclared;
}

/**
 * **Whether a person-scoped reader takes the booker's "Under 18"** (issue
 * #2553, Option A, Aaron 2026-10-24).
 *
 * The diver record and a counter rental read a person with no seat in hand.
 * They take the stamp from any of this person's seats that still stands: not
 * cancelled, on a departure that is live, scheduled, and not yet back
 * (`hasReturned`, so a boat out, or running late, still counts). One such seat is enough, because the roster for that
 * seat already asks for the guardian, and the record must not say "Signed"
 * over the release the roster blocks. A seat that no longer stands, or a dive
 * already over, says nothing about the person today.
 *
 * It only feeds `guardianSignatureRequired`, where a date of birth on file
 * still decides. Nothing ever writes a date of birth from the stamp.
 */
export function minorDeclaredOnLiveUpcomingSeat(
  seats: readonly {
    status: string;
    minorDeclaredAt: Date | null;
    trip: { deletedAt: Date | null; status: string; endsAt: Date };
  }[],
  now: Date,
): boolean {
  return seats.some((seat) => seat.minorDeclaredAt !== null && seatStandsAhead(seat, now));
}

/** A seat that still stands: not cancelled, on a live, scheduled departure not yet back. */
export function seatStandsAhead(
  seat: { status: string; trip: { deletedAt: Date | null; status: string; endsAt: Date } },
  now: Date,
): boolean {
  return (
    seat.status !== "cancelled" &&
    seat.trip.deletedAt === null &&
    seat.trip.status === "scheduled" &&
    !hasReturned(seat.trip.endsAt, now)
  );
}

/** The shop-local calendar day a signing instant fell on. */
export function signingDate(signedAt: Date, timezone: string): CalendarDate {
  return calendarDateInTimezone(signedAt, timezone);
}

/** A record a guardian has co-signed, whatever else is true about it. */
function waiverSignedByGuardian(record: Pick<WaiverRecord, "guardianSignedAt">): boolean {
  return Boolean(record.guardianSignedAt);
}

/**
 * **The gate.** A signed release that a minor gave alone.
 *
 * Measured on the day the diver *signed*, not today: a release a seventeen-
 * year-old executed solo does not become valid on their eighteenth birthday,
 * so the question is whether a guardian was needed when the pen moved. Only a
 * record with a signature on it can be missing one — a pending link, an
 * expired link and a record that was never signed are somebody else's
 * blocker, and the readiness engine names those first.
 *
 * Reaches three places, and deliberately the same predicate in each: the
 * readiness engine raises `guardian_signature_missing` on it, the issue path
 * refuses to treat such a record as *standing* so a fresh link (which asks
 * for both signatures) can go out, and the diver record's status reads it as
 * its own state rather than as "Signed".
 */
export function guardianSignatureMissing(
  record: Pick<WaiverRecord, "status" | "signedAt" | "completedAt" | "guardianSignedAt">,
  signer: GuardianSigner,
): boolean {
  if (record.status !== "completed" && record.status !== "medical_review") return false;
  const signedAt = record.signedAt ?? record.completedAt;
  if (!signedAt) return false;
  if (waiverSignedByGuardian(record)) return false;
  return guardianSignatureRequired(
    signer.dateOfBirth,
    signingDate(signedAt, signer.timezone),
    signer.minorDeclared,
  );
}

/**
 * The guardian half of a record, for a surface that shows a signature — or
 * null when nobody co-signed, or when erasure has taken the name
 * (`src/features/records/anonymize.ts` strips it and keeps the fact of the signature).
 */
export function guardianSignatureOf(
  record: Pick<WaiverRecord, "guardianSignedAt" | "guardianName" | "guardianRelationship">,
): GuardianSignature | null {
  if (!record.guardianSignedAt || !record.guardianName) return null;
  if (!isGuardianRelationship(record.guardianRelationship)) return null;
  return { name: record.guardianName, relationship: record.guardianRelationship };
}
