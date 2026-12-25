import { type GuardianSigner, guardianSignatureMissing } from "@/lib/people/guardian";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { type MedicalWaiverMark, medicalWaiverMark } from "./medical-mark";
import { physicianEvaluationDay } from "./physician-answer-day";
import {
  clearanceEvaluatedAt,
  isCleanCompletion,
  isCompletedWaiverCurrent,
  isUnclearedReferral,
  outranksOlderSignatures,
  type ReleaseLapse,
  signatureTime,
  WAIVER_SIGNATURE_VALIDITY_MS,
  type WaiverRecord,
} from "./waivers";

/**
 * **The one word list for where a waiver stands**. Every surface
 * that names a waiver's standing (readiness, the roster, the diver record, the
 * counter, the incident log) reads it through {@link waiverStanding} or
 * {@link shopWaiverStanding}, so the same release can never be called two
 * things on two screens. The stored `status` column is never a word a surface
 * shows, but it is still an input: `medical_review` is what marks a referral,
 * and the gates (`isUnclearedReferral`, `isUnresolvedMedicalHold`) read it. A
 * signature stamp alone never makes a record `signed`.
 *
 * - `none`: nothing stands and no link is out.
 * - `awaiting_signature`: a link is out and unsigned.
 * - `signed`: a clean signature (or a cleared referral) that stands.
 * - `lapsed`: signed here before, and the signature no longer stands (aged
 *   out, against changed terms, or replaced by a fresh link). Sign again.
 * - `guardian_missing`: signed and current, by a minor alone.
 * - `medical_review`: a referral waits on a physician; fails closed.
 * - `medical_not_cleared`: the physician answered no; fails closed.
 */
export type WaiverStanding =
  | "none"
  | "awaiting_signature"
  | "signed"
  | "lapsed"
  | "guardian_missing"
  | "medical_review"
  | "medical_not_cleared"
  /**
   * A release this person signed was changed after signing (its seal failed): readiness holds the
   * seat, and the desk's next step is a
   * fresh signature. Only the seat's reading says this (`seatWaiverStanding`).
   */
  | "seal_failed";

/**
 * Where a diver stands with **the shop**, independent of any one booking.
 *
 * A release is signed once and carries across every booking the diver has here
 * ({@link effectiveWaiverForBooking}), so "has this person signed?" is a fact
 * about the diver and the shop — not about a seat on Saturday's boat. This is
 * that fact, for the diver record, where staff go to answer it.
 *
 * Codes, never sentences: the surface picks the words. Deliberately carries
 * dates and nothing else from the signed evidence — never the medical answers,
 * which stay on the waiver surfaces that exist to review them.
 */
export type ShopWaiverStanding =
  | { state: "none" }
  /** Signed, clean, against current terms, and inside the validity window. */
  | {
      state: "signed";
      /** The signed record itself, so the diver record can open it. */
      recordId: string;
      signedAt: Date;
      expiresAt: Date;
      /**
       * True when the release stands today and runs out before the departure
       * the caller named (`through`): the seat is blocked for it
       * on the roster, so this record must not read as plain "Signed".
       * `expiresAt` is then the first of its clocks to end.
       */
      runsOutBeforeTrip: boolean;
      medical: MedicalWaiverMark | null;
    }
  /**
   * Signed before, but the signature no longer stands — aged past the validity
   * window, or given against terms the shop has since edited. Either way the
   * diver signs again, and `signedAt` says how long ago they last did.
   */
  | { state: "lapsed"; signedAt: Date }
  /**
   * Signed, current — and given by a minor alone (ADR
   * 20260907-guardian-co-signature). Not "Signed": readiness blocks on it, and
   * the way out is the same as `lapsed`'s, a fresh link that asks for both
   * signatures. `signedAt` says when the solo signature was given.
   */
  | { state: "guardian_missing"; signedAt: Date }
  /** A health disclosure is waiting on a person, and fails closed until it is resolved. */
  | { state: "medical_review"; at: Date }
  /**
   * The physician answered and the answer was no. The block is
   * the same block — this diver does not board — and the difference is that
   * there is nothing left to wait for, so the shop can stop chasing and the
   * crew can be told before the dock instead of at it. `at` is still the
   * disclosure the refusal answers, so the row ages the way every other waiver
   * row does; `declinedAt` is when the shop recorded the answer.
   */
  | {
      state: "medical_not_cleared";
      at: Date;
      declinedAt: Date;
      evaluatedOn: CalendarDate | null;
      /**
       * The refused evaluation itself, when the shop attached it — the same
       * door a clearance gets (`MedicalWaiverMark.clearance`). A physician's
       * letter saying *no* is the one a claims adjuster asks for first, and
       * storing it with no way back to it is retention with no retrieval
       * value.
       */
      /** `fromDiver`: the file is the form the diver sent, accepted by staff. */
      evaluation: { recordId: string; documentOnFile: boolean; fromDiver: boolean };
    };

/**
 * The diver's standing with the shop, from their signed evidence here.
 *
 * Mirrors {@link effectiveWaiverForBooking}'s precedence, minus the booking: an
 * unresolved medical hold no older than the last clean signature wins, because a
 * health disclosure made at or after that signature means the signature can no
 * longer be trusted. Fails closed on anything missing.
 *
 * `personSignedWaivers` is the diver's completed and medical-review records at
 * this shop, superseded ones excluded but for an uncleared referral and a
 * clean signature a fresh link replaced (`listSignedWaiversByPerson`).
 */
export function shopWaiverStanding(input: {
  personSignedWaivers: readonly WaiverRecord[];
  currentTemplateVersion: number | null;
  /**
   * Who the diver is, for the guardian rule (`src/lib/people/guardian.ts`). A caller
   * that omits it gets the answer every adult gets; the diver record and the
   * readiness thread both pass it, so a minor's solo signature reads as its
   * own state there rather than as "Signed".
   */
  signer?: GuardianSigner;
  now?: Date;
  /**
   * The trip-scoped instant of the diver's upcoming seat (`waiverClockInstant`). A release that
   * stands today but not then reads
   * `runsOutBeforeTrip`, the same answer the roster gives that seat.
   */
  through?: Date;
}): ShopWaiverStanding {
  const now = input.now ?? nowDate();
  const timeZone = input.signer?.timezone ?? "UTC";
  const standsAt = (record: WaiverRecord, at: Date) =>
    isCompletedWaiverCurrent(record, input.currentTemplateVersion, at);
  const newest = (records: readonly WaiverRecord[]) =>
    [...records].sort((a, b) => signatureTime(b) - signatureTime(a))[0];
  const through = input.through && input.through.getTime() > now.getTime() ? input.through : now;
  const clean = newest(input.personSignedWaivers.filter((record) => standsAt(record, through)));
  const cleanNow = newest(input.personSignedWaivers.filter((record) => standsAt(record, now)));

  const standing = clean ?? cleanNow;
  const cleanTime = standing ? signatureTime(standing) : Number.NEGATIVE_INFINITY;
  const hold = input.personSignedWaivers
    .filter(outranksOlderSignatures)
    .filter((record) => signatureTime(record) >= cleanTime)
    .sort((a, b) => signatureTime(b) - signatureTime(a))[0];
  if (hold) {
    const at = new Date(signatureTime(hold));
    // The word is the record's own standing, read through the one derivation.
    return waiverStanding(hold) === "medical_not_cleared" && hold.medicalClearanceDeclinedAt
      ? {
          state: "medical_not_cleared",
          at,
          declinedAt: hold.medicalClearanceDeclinedAt,
          evaluatedOn: physicianEvaluationDay(hold),
          evaluation: {
            recordId: hold.id,
            documentOnFile: Boolean(hold.medicalClearanceDocumentUrl),
            fromDiver: hold.medicalClearanceDocumentFromDiver,
          },
        }
      : { state: "medical_review", at };
  }

  // The same precedence the readiness engine applies: a hold outranks it, and
  // it outranks "Signed". The record still *is* the diver's current signature
  // for every other purpose; it is only the standing that changes word.
  if (standing && input.signer && guardianSignatureMissing(standing, input.signer)) {
    return { state: "guardian_missing", signedAt: new Date(signatureTime(standing)) };
  }

  if (clean) {
    return {
      state: "signed",
      recordId: clean.id,
      signedAt: new Date(signatureTime(clean)),
      expiresAt: new Date(signatureTime(clean) + WAIVER_SIGNATURE_VALIDITY_MS),
      runsOutBeforeTrip: false,
      medical: medicalWaiverMark(clean, input.personSignedWaivers, timeZone),
    };
  }
  // Standing today, gone by the departure: the seat is blocked, and the desk
  // reads why instead of "Signed".
  if (cleanNow) {
    const evaluatedAt = clearanceEvaluatedAt(cleanNow);
    const signatureEnds = signatureTime(cleanNow) + WAIVER_SIGNATURE_VALIDITY_MS;
    return {
      state: "signed",
      recordId: cleanNow.id,
      signedAt: new Date(signatureTime(cleanNow)),
      expiresAt: new Date(
        evaluatedAt === null
          ? signatureEnds
          : Math.min(signatureEnds, evaluatedAt + WAIVER_SIGNATURE_VALIDITY_MS),
      ),
      runsOutBeforeTrip: true,
      medical: medicalWaiverMark(cleanNow, input.personSignedWaivers, timeZone),
    };
  }

  // Nothing current, but they have signed here before: "sign again", not
  // "never signed". The two send staff down very different conversations.
  const lapsed = input.personSignedWaivers
    .filter(isCleanCompletion)
    .sort((a, b) => signatureTime(b) - signatureTime(a))[0];
  if (lapsed) return { state: "lapsed", signedAt: new Date(signatureTime(lapsed)) };

  return { state: "none" };
}

/** What {@link waiverStanding} can say of one record, without the diver's other evidence. */
export type RecordWaiverStanding = Extract<
  WaiverStanding,
  "none" | "awaiting_signature" | "signed" | "medical_review" | "medical_not_cleared"
>;

/**
 * **One record's standing**, from the record alone. Callers hand
 * in the record a resolver already chose (`effectiveWaiverForBooking`,
 * `effectiveReleaseForRiderSeat`), so currency is not asked again here. An
 * unsigned release waits for its signature: it has no clock of its own, the
 * link that opens it does.
 */
export function waiverStanding(record: WaiverRecord | null): RecordWaiverStanding {
  if (!record) return "none";
  if (isCleanCompletion(record)) return "signed";
  // A refusal is not a third kind of pending. It blocks exactly as the hold
  // does (`isUnresolvedMedicalHold` does not read the refusal) and says so in
  // its own word, so nobody reads "waiting" and goes chasing an answer that
  // has already arrived.
  if (isUnclearedReferral(record)) {
    return record.medicalClearanceDeclinedAt ? "medical_not_cleared" : "medical_review";
  }
  return "awaiting_signature";
}

/**
 * **What one seat's waiver stands at, in the one word list**.
 *
 * Why, at length: `docs/engineering/code-notes/lib-waivers-waivers.md`, "SeatWaiverStanding".
 */
export type SeatWaiverStanding = {
  standing: WaiverStanding;
  control: WaiverStanding;
  refusalRetired: boolean;
};

export function seatWaiverStanding(input: {
  /** The release the seat stands on, as the readiness engine resolved it. */
  effective: WaiverRecord | null;
  /** The seat's own current record: the link the desk's next step would resend. */
  own: WaiverRecord | null;
  /** {@link releaseLapseForBooking}'s answer for the seat. */
  releaseLapse: ReleaseLapse | null;
  /** {@link guardianSignatureMissing} over `effective`, for the diver as the seat sees them. */
  guardianMissing: boolean;
  /** {@link bookingRecordLapsed} over `own`, at the seat's waiver clock. */
  ownLapsed: boolean;
  /** Any release of this person failed its seal (`personSealFailed`). */
  sealFailed?: boolean;
}): SeatWaiverStanding {
  const word = waiverStanding(input.effective);
  // A changed release reads as what it is, never "Signed" beside the hold
  //. The next step is a fresh link, or the one already
  // out if the desk has sent it.
  if (input.sealFailed || input.effective?.integrityValid === false) {
    const own = waiverStanding(input.own);
    return {
      standing: "seal_failed",
      control: own === "awaiting_signature" ? own : "seal_failed",
      refusalRetired: false,
    };
  }
  const refusalRetired = word === "medical_not_cleared" && Boolean(input.effective?.supersededAt);
  if (refusalRetired) {
    const own = waiverStanding(input.own);
    return {
      standing: word,
      control: own === "signed" && input.ownLapsed ? "lapsed" : own,
      refusalRetired,
    };
  }
  const standing: WaiverStanding =
    word === "none" && input.releaseLapse
      ? "lapsed"
      : word === "signed" && input.guardianMissing
        ? "guardian_missing"
        : word;
  return { standing, control: standing, refusalRetired };
}
