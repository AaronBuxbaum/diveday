import { type GuardianSignature, guardianSignatureOf } from "@/lib/people/guardian";
import { mustExist } from "@/lib/platform/must-exist";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { flaggedMedicalPrompts } from "./medical";
import { physicianAnswerDay, physicianEvaluationDay } from "./physician-answer-day";
import {
  clearanceEvaluatedAt,
  isCleanCompletion,
  isStandingRefusal,
  isUnclearedReferral,
  isUnresolvedMedicalHold,
  signatureTime,
  type WaiverRecord,
} from "./waivers";

export type MedicalWaiverMark = {
  at: Date;
  /**
   * "digital" — the diver answered the medical questionnaire themselves.
   * "paper" — staff attested a reviewed paper medical (in person).
   * "imported" — trusted from the prior shop's own acceptance, never reviewed
   * here (ADR 20260724-import-waiver-acceptance). "cleared" — the questionnaire
   * referred this diver and a physician's evaluation was recorded against that
   * record; its date is **the evaluation**, because that is the
   * day the fitness question was actually answered and the day its own clock
   * starts. The first three run one 365-day clock from the signature; a cleared
   * record runs two and stands while both do (`isCompletedWaiverCurrent`), so
   * the date shown is the one that expires first in practice.
   */
  source: "digital" | "paper" | "imported" | "cleared";
  /**
   * **A referral this signature stands over, that nobody ever resolved**
   * — the date of it, or null in the ordinary case.
   *
   * Why, at length: `docs/engineering/code-notes/lib-waivers-waivers.md`, "overriddenReferralAt".
   */
  overriddenReferralAt: Date | null;
  /**
   * The referral itself — its record and date — so a surface that can open a
   * record links the warning to it. `overriddenReferralAt` is
   * this one's `at`, kept for the dated surfaces that carry no id (the
   * offline manifest carries the day and nothing else of the record).
   */
  overriddenReferral: OverriddenReferral | null;
  /**
   * **An earlier release a physician refused, that this one stands over**
   * ({@link overriddenRefusal}) — its record and date, or null. A warning,
   * never a block: the crew reads it with a link to the refused record.
   */
  overriddenRefusal: OverriddenRefusal | null;
  /**
   * **The record a `cleared` mark hangs on, and whether the physician's
   * evaluation itself is stored against it** — null for every
   * other source.
   *
   * Derived here rather than by the diver record, because this function is
   * already the one place that decides "this release stands because a
   * physician cleared it", and a second selection of that record elsewhere
   * would be a second chance to select a different one.
   *
   * The URL is deliberately **not** here. It names the shop's own storage
   * layout, it is useless to any reader — the bucket blocks public access —
   * and this mark travels to surfaces the crew reads. What travels is the id
   * of a row and a boolean; opening the file is a permission-gated route
   * (`/api/medical-clearances/[recordId]`).
   */
  clearance: { recordId: string; documentOnFile: boolean; fromDiver: boolean } | null;
  /**
   * **Who co-signed a minor's release**, or null (ADR
   * 20260907-guardian-co-signature). Rides on the mark because the mark is
   * already the one derivation of "this is the release standing today" that
   * the manifest, the roster and the diver record all read — so "signed by
   * guardian" is said the same way on every surface that shows a signature.
   * Null after erasure took the name; the fact of the co-signature is on the
   * record and inside its seal either way.
   */
  guardian: GuardianSignature | null;
};

/**
 * The most recent unresolved referral a standing clean signature sits on top of.
 *
 * Exported because two surfaces need the same answer from different starting
 * points — the diver record via {@link shopWaiverStanding}, the boat manifest via
 * the readiness row — and a second derivation of a safety fact is a second
 * chance to derive it differently.
 *
 * Strictly older, and never the standing record itself: a hold at or after the
 * signature already wins outright in both resolvers above, so it is a *block*
 * rather than something the crew is being warned about.
 */
export function overriddenReferralAt(
  standing: WaiverRecord | null,
  personSignedWaivers: readonly WaiverRecord[],
  timeZone = "UTC",
): Date | null {
  return overriddenReferral(standing, personSignedWaivers, timeZone)?.at ?? null;
}

/**
 * An unresolved referral a standing clean release stands over: its record,
 * whose it is (the record's page lives under the person), and when it was
 * signed.
 */
export type OverriddenReferral = { recordId: string; personId: string; at: Date };

/**
 * {@link overriddenReferralAt} with the record it is about, so the warning
 * can link to the referral. The one derivation: the date above
 * is read from this.
 *
 * **Kept as a warning, not a block, by decision** (amending H-20261007-after-physician-says-no). A
 * later clean signature clears the diver even over
 * a referral no physician answered, as it does over a physician's "no"; every
 * surface that warns about the refusal warns about this too, with the
 * referral one tap away. `effectiveWaiverForBooking` is unchanged.
 */
export function overriddenReferral(
  standing: WaiverRecord | null,
  personSignedWaivers: readonly WaiverRecord[],
  timeZone = "UTC",
): OverriddenReferral | null {
  if (!standing || !isCleanCompletion(standing)) return null;
  const standingTime = signatureTime(standing);
  const records = personSignedWaivers.some((record) => record.id === standing.id)
    ? personSignedWaivers
    : [...personSignedWaivers, standing];
  const referral = personSignedWaivers
    .filter((record) => isUnclearedReferral(record) && !isStandingRefusal(record))
    .filter((record) => record.id !== standing.id && signatureTime(record) < standingTime)
    .filter((record) => !answeredByLaterClearance(record, records, timeZone))
    .sort((a, b) => signatureTime(b) - signatureTime(a))[0];
  return referral
    ? { recordId: referral.id, personId: referral.personId, at: new Date(signatureTime(referral)) }
    : null;
}

/**
 * When a physician's answer was given, for ordering a "yes" against a "no".
 * The evaluation's own day first, because two referrals can be answered out
 * of the order they were signed in; the moment staff recorded it breaks a tie
 * within one day, and stands in when no day was stored.
 */
function decisionOrder(record: WaiverRecord): [number, number] {
  const recorded = mustExist(
    [record.medicalClearedAt, record.medicalClearanceDeclinedAt].find((at) => at !== null),
    "a physician's answer",
  ).getTime();
  const day = record.medicalClearanceEvaluatedOn
    ? Date.parse(`${record.medicalClearanceEvaluatedOn}T00:00:00.000Z`)
    : Number.NaN;
  return [Number.isFinite(day) ? day : recorded, recorded];
}

function compareDecisions(a: WaiverRecord, b: WaiverRecord): number {
  const [dayA, recordedA] = decisionOrder(a);
  const [dayB, recordedB] = decisionOrder(b);
  return dayA - dayB || recordedA - recordedB;
}

/**
 * **A referral a physician has since answered on another record**: a clearance
 * evaluated on or after the referral's shop-local day (the day rule
 * `recordMedicalEvaluation` applies to its own record), on a record that
 * flagged at least every question this one did — {@link overriddenRefusal}'s
 * rule for a refusal. Without it the record read "stood over a referral"
 * beside "Cleared by physician" for one diver. A clearance decided before the
 * diver disclosed again answers nothing about the new disclosure.
 */
function answeredByLaterClearance(
  referral: WaiverRecord,
  records: readonly WaiverRecord[],
  timeZone: string,
): boolean {
  const referredOn = calendarDateInTimezone(new Date(signatureTime(referral)), timeZone);
  const referredDay = Date.parse(`${referredOn}T00:00:00.000Z`);
  const referred = flaggedPromptsOf(referral);
  return records.some(
    (record) =>
      record.id !== referral.id &&
      record.medicalClearedAt !== null &&
      decisionOrder(record)[0] >= referredDay &&
      referred.every((prompt) => flaggedPromptsOf(record).includes(prompt)),
  );
}

/** The questions a record flagged, which are what a physician answered. */
function flaggedPromptsOf(record: WaiverRecord): string[] {
  return record.medicalAnswers ? flaggedMedicalPrompts(record.medicalAnswers) : [];
}

/**
 * **The physician's "no" a standing clean signature sits on top of** — the
 * refused record and when the physician's answer was recorded, or null in the
 * ordinary case.
 *
 * Why, at length: `docs/engineering/code-notes/lib-waivers-waivers.md`, "overriddenRefusal".
 */
export function overriddenRefusal(
  standing: WaiverRecord | null,
  personSignedWaivers: readonly WaiverRecord[],
): OverriddenRefusal | null {
  if (!standing || !isCleanCompletion(standing)) return null;
  const candidates = personSignedWaivers.some((record) => record.id === standing.id)
    ? personSignedWaivers
    : [...personSignedWaivers, standing];
  return unansweredRefusal(candidates, signatureTime(standing));
}

/**
 * An earlier release a physician refused: its record, when staff recorded the
 * "no", and the physician's own evaluation day when one was stored. The day is
 * what a crew reads; `at` stands in without it.
 */
export type OverriddenRefusal = {
  recordId: string;
  /** Whose record it is: the record's page lives under the person. */
  personId: string;
  at: Date;
  /** Optional so a mark built by hand (a test, an older fixture) still types. */
  evaluatedOn?: CalendarDate | null;
};

/**
 * **A rider boarding on a release a medical holds** (H-20261009-rider-snorkeler-medical). A rider
 * is never held at the rail on a referral or a physician's
 * "no" — they stay on the boat — but the crew still sees it, as a warning that
 * says "riding only", never as a blocker.
 *
 * `not_cleared` when a physician's "no" stands that no later clearance has
 * answered — the release itself, an earlier one ({@link overriddenRefusal}'s
 * rule), or one signed after it and since retired, which the rider path skips
 * past — dated by the physician's evaluation day when stored. `referral` when
 * the release is an unresolved referral and no refusal stands. Otherwise null
 * for a clean release, which the ordinary warnings already cover.
 *
 * Only for the release `effectiveReleaseForRiderSeat` chose; a seat held to the
 * medical is blocked by the same record instead.
 */
export type RiderMedicalHold = {
  kind: "not_cleared" | "referral";
  at: Date;
  evaluatedOn?: CalendarDate | null;
};

export function riderMedicalHold(
  release: WaiverRecord | null,
  personSignedWaivers: readonly WaiverRecord[],
): RiderMedicalHold | null {
  if (!release) return null;
  const records = personSignedWaivers.some((record) => record.id === release.id)
    ? personSignedWaivers
    : [...personSignedWaivers, release];
  const held = isUnresolvedMedicalHold(release);
  // A "no" signed *after* the release the rider stands on — a refusal retired
  // so its seat could take a new link, which the rider path does not choose —
  // is warned about whatever the release is.
  // On a held release every unanswered "no" counts, its own and earlier ones
  // too; on a clean one an earlier "no" is `overriddenRefusal`'s warning.
  const refusal = unansweredRefusal(
    records,
    Number.POSITIVE_INFINITY,
    held ? Number.NEGATIVE_INFINITY : signatureTime(release),
  );
  if (refusal) {
    return { kind: "not_cleared", at: refusal.at, evaluatedOn: refusal.evaluatedOn ?? null };
  }
  return held ? { kind: "referral", at: new Date(signatureTime(release)) } : null;
}

/**
 * **The days a crew reads beside a medical warning**, in the shop's zone:
 * the physician's evaluation day for an earlier refusal (falling back to the
 * day staff recorded it), the day of a referral a release stands over, and
 * for a rider ({@link riderMedicalHold}) the day of the refusal or referral
 * they board under, riding only. One derivation for the live roll call and
 * the offline dock copy, so the two never print different days. Absent keys
 * mean no warning.
 */
export function medicalWarningDays(
  mark: Pick<MedicalWaiverMark, "overriddenRefusal" | "overriddenReferralAt"> | null | undefined,
  timeZone: string,
  riderHold?: RiderMedicalHold | null,
): MedicalWarningDays {
  const refusal = mark?.overriddenRefusal;
  const referral = mark?.overriddenReferralAt;
  const riderDay = riderHold ? physicianAnswerDay(riderHold, timeZone) : null;
  return {
    ...(refusal ? { refusedOn: physicianAnswerDay(refusal, timeZone) } : {}),
    ...(referral ? { referredOn: calendarDateInTimezone(referral, timeZone) } : {}),
    ...(riderHold?.kind === "not_cleared" && riderDay ? { ridingNotClearedOn: riderDay } : {}),
    ...(riderHold?.kind === "referral" && riderDay ? { ridingReferredOn: riderDay } : {}),
  };
}

export type MedicalWarningDays = {
  refusedOn?: CalendarDate;
  referredOn?: CalendarDate;
  /** A rider boarding, riding only, under a physician's standing "no" (H-20261009-rider-snorkeler-medical). */
  ridingNotClearedOn?: CalendarDate;
  /** A rider boarding, riding only, under a referral nobody answered (H-20261009-rider-snorkeler-medical). */
  ridingReferredOn?: CalendarDate;
};

/**
 * The physician's "no" on file that no later clearance has answered
 * ({@link overriddenRefusal}'s rule), among refusals signed before
 * `signedBefore`.
 */
function unansweredRefusal(
  records: readonly WaiverRecord[],
  signedBefore: number,
  /** Exclusive lower bound on the refusal's signature; none by default. */
  signedAfter = Number.NEGATIVE_INFINITY,
): OverriddenRefusal | null {
  const refusals = records
    .filter(
      (record) =>
        isStandingRefusal(record) &&
        signatureTime(record) < signedBefore &&
        signatureTime(record) > signedAfter,
    )
    .sort((a, b) => compareDecisions(b, a));
  for (const refusal of refusals) {
    const refused = flaggedPromptsOf(refusal);
    const answered = records.some(
      (record) =>
        record.medicalClearedAt &&
        compareDecisions(record, refusal) > 0 &&
        refused.every((prompt) => flaggedPromptsOf(record).includes(prompt)),
    );
    if (!answered && refusal.medicalClearanceDeclinedAt) {
      return {
        recordId: refusal.id,
        personId: refusal.personId,
        at: refusal.medicalClearanceDeclinedAt,
        evaluatedOn: physicianEvaluationDay(refusal),
      };
    }
  }
  return null;
}

/**
 * When and how a diver's medical currency was last established, for spotting a
 * statement drifting toward a year stale. A digital completion carries the
 * questionnaire; a staff paper attestation (`in_person_attested`) carries a
 * staff-affirmed review; an imported record carries the prior shop's own
 * clearance — all three surface a date, *distinctly*, rather than reading as a
 * missing medical next to a dated one. Only a clean completion counts; a
 * pending or in-review record has no settled medical to show.
 */
export function medicalWaiverMark(
  record: WaiverRecord | null,
  /**
   * The diver's other signed evidence at this shop, so the mark can say whether
   * this signature replaced an unresolved referral rather than answering one.
   * Defaults to nothing, which reads as "no referral behind it" —
   * the honest answer for a caller holding one record and no history.
   */
  personSignedWaivers: readonly WaiverRecord[] = [],
  timeZone = "UTC",
): MedicalWaiverMark | null {
  if (record === null || !isCleanCompletion(record)) return null;
  const at = record.signedAt ?? record.completedAt;
  if (!at) return null;
  const referral = overriddenReferral(record, personSignedWaivers, timeZone);
  const overridden = referral?.at ?? null;
  const refusal = overriddenRefusal(record, personSignedWaivers);
  const guardian = guardianSignatureOf(record);
  // A referral a physician cleared is the strongest medical evidence a shop
  // ever holds, and staff reading the record need to see that it is not an
  // ordinary self-declaration — so it is its own source rather than "digital".
  //
  // Dated by the **evaluation**, never by the moment a staffer typed it in: the
  // mark exists for spotting a statement drifting toward a year stale, and a
  // data-entry stamp would show the crew a date ten months fresher than the
  // clock the release actually ages on.
  if (record.medicalClearedAt) {
    const evaluatedAt = clearanceEvaluatedAt(record);
    return {
      at: evaluatedAt === null ? record.medicalClearedAt : new Date(evaluatedAt),
      source: "cleared",
      overriddenReferralAt: overridden,
      overriddenReferral: referral,
      overriddenRefusal: refusal,
      clearance: {
        recordId: record.id,
        documentOnFile: Boolean(record.medicalClearanceDocumentUrl),
        fromDiver: record.medicalClearanceDocumentFromDiver,
      },
      guardian,
    };
  }
  // Every other source has no clearance behind it by construction — the branch
  // above is the only one a `medical_cleared_at` can reach.
  const uncleared = {
    overriddenReferralAt: overridden,
    overriddenReferral: referral,
    overriddenRefusal: refusal,
    clearance: null,
    guardian,
  } as const;
  if (record.signatureMethod === "imported") return { at, source: "imported", ...uncleared };
  if (record.medicalAnswers) return { at, source: "digital", ...uncleared };
  if (record.signatureMethod === "in_person_attested") {
    return { at, source: "paper", ...uncleared };
  }
  return null;
}
