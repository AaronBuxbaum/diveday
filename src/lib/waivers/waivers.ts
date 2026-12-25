import type { MedicalAnswers, WaiverRecord as StoredWaiverRecord } from "@/db/schema";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { needsPhysicianReview } from "./medical";

/**
 * **A waiver record as a status decision reads it**: every column but the
 * release text, the unsigned draft and the seal
 * (`WAIVER_STATE_COLUMNS`, src/db/waivers/waiver-record-columns.ts). Every rule in
 * this file decides from status, signature and clearance stamps, so each takes
 * this narrower shape: a roster or readiness pass can hand over the light row,
 * and a whole stored record still fits.
 */
export type WaiverStateFields = Omit<
  StoredWaiverRecord,
  "templateBody" | "shopAnswers" | "medicalAlert" | "integrityHash"
>;

export type WaiverRecord = WaiverStateFields;

/**
 * A neutral starting release so a new shop is never left with a blank waiver.
 * It is sample text, not legal advice: shops are expected to edit it (each edit
 * is saved as a new version), and their own counsel should review the wording.
 */
export const DEFAULT_WAIVER_TITLE = "Diving Release & Liability Waiver";

export const DEFAULT_WAIVER_BODY = [
  "Release of Liability, Waiver of Claims, and Assumption of Risk",
  "",
  "I understand that scuba diving, snorkeling, and boat travel carry inherent risks — including changing weather and sea conditions, boat and equipment handling, marine life, decompression illness, barotrauma, and other hazards that can lead to serious injury or death.",
  "",
  "I confirm that I am in good physical and mental condition to dive, that I am not diving under the influence of alcohol or drugs, and that I will tell the crew before departure if my health, certification, or comfort changes.",
  "",
  "I agree to follow all briefings and instructions from the crew, to use the equipment as trained, to dive within the limits of my certification and experience, and to end any dive I am not comfortable with.",
  "",
  "Knowing these risks, I voluntarily assume full responsibility for them and, to the fullest extent permitted by law, release and hold harmless the dive shop, its staff, boat crew, and vessel from any claim arising from my participation, except for injury caused by their gross negligence or willful misconduct.",
  "",
  "I have read this release in full, understand it, and agree to it freely.",
].join("\n");

/**
 * **The live release is still DiveDay's starting text, byte for byte.**
 *
 * Sign-up publishes {@link DEFAULT_WAIVER_BODY} as a new shop's version 1
 * (`src/features/shop-setup/shop-signup.ts`), so divers can sign it the hour the shop goes
 * live. Until somebody at the shop publishes their own words, the Waivers page
 * says the text is sample wording and the first-run checklist keeps "Read your
 * release" open. A shop with no release at all reads as sample too: the editor
 * offers the same text.
 */
export function isSampleRelease(body: string | null | undefined): boolean {
  return body == null || body === DEFAULT_WAIVER_BODY;
}

// This file is reachable from client components through `src/lib/boarding/readiness/`
// and `src/i18n/readiness-labels.ts`, so it imports no `node:crypto`: that one
// import once put 440 KB of Node polyfills, `eval` and all, into the
// first-load bundle of the public schedule. A waiver's link is a capability
// (`src/lib/accounts/capabilities.ts`).

/** Any referral-flagged "yes" needs physician review; fails closed (medical.ts). */
export function needsMedicalReview(answers: MedicalAnswers): boolean {
  return needsPhysicianReview(answers);
}

/**
 * How long a signed waiver keeps satisfying a diver's *future* trips. A diver
 * signs once; the signature carries forward until it ages out. Bounded rather
 * than forever because the release also carries a medical questionnaire, and a
 * medical statement a year stale is no longer trustworthy evidence of fitness.
 */
export const WAIVER_SIGNATURE_VALIDITY_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * How far ahead of the clock a signing date may sit and still stand. An imported paper date is noon
 * in the shop's zone, at most twelve hours ahead of the clock on the shop's own today;
 * a date past the tolerance is one the shop has not reached, and fails closed.
 */
const SIGNATURE_FUTURE_TOLERANCE_MS = 14 * 60 * 60 * 1000;

/**
 * When a record's signature happened, for recency comparisons and its year:
 * the earlier of the signing date it claims and the instant the signature
 * reached the shop (`completedAt`, from the app's clock), so a claimed date
 * can never sort a record ahead of evidence written after it.
 * Link creation (`createdAt`) is only the fallback for a record with neither
 * stamp: a link goes out before it is signed, so it would date the signature
 * too early.
 */
export function signatureTime(record: WaiverRecord): number {
  const stamps = [record.signedAt, record.completedAt].flatMap((stamp) =>
    stamp ? [stamp.getTime()] : [],
  );
  return stamps.length > 0 ? Math.min(...stamps) : record.createdAt.getTime();
}

/**
 * When the shop had the record: the later of its signature and the instant
 * the signature reached the shop (`completedAt`), or the row's creation for a
 * record never completed. What {@link recordAsOf} asks of a past departure.
 */
function receivedTime(record: WaiverRecord): number {
  return Math.max(signatureTime(record), (record.completedAt ?? record.createdAt).getTime());
}

/**
 * A medical hold nobody has resolved — the thing that fails closed.
 *
 * The questionnaire refers a diver, the record parks in `medical_review`, and
 * readiness refuses to board them. A physician evaluation recorded against that
 * record (`medicalClearedAt`) is what ends the hold; absence of one
 * is every other case, including the overwhelmingly common one of a record that
 * never needed clearing. Fails closed by construction: only an explicit
 * clearance narrows this, never the lack of a field.
 *
 * **A recorded refusal is still a hold**, and deliberately reads
 * as one here: `medicalClearanceDeclinedAt` is not consulted, so a diver whose
 * physician said no stays exactly as blocked as one nobody has heard from. The
 * refusal changes what the surfaces *say* — an answer arrived, stop chasing —
 * and nothing about who boards. Anything that wants that distinction asks
 * {@link waiverStanding}, which is presentation; this one is the gate.
 */
export function isUnresolvedMedicalHold(
  record: Pick<WaiverRecord, "status" | "supersededAt" | "medicalClearedAt">,
): boolean {
  return isUnclearedReferral(record) && !record.supersededAt;
}

/**
 * **Whether this release still waits on a physician's written answer**: an
 * {@link isUnresolvedMedicalHold} nobody has answered either way, on a diver
 * not erased. Built from the hold rather than spelled beside it, so the
 * doctor's page and the held waiver page can never disagree about a hold
 * (security review of layer r5-3, N2). A physician's "no" still holds the
 * diver; it only means there is no form left to take to a doctor.
 */
export function awaitsPhysician(
  record: Pick<
    WaiverRecord,
    "status" | "supersededAt" | "medicalClearedAt" | "medicalClearanceDeclinedAt" | "anonymizedAt"
  >,
): boolean {
  return (
    isUnresolvedMedicalHold(record) && !record.medicalClearanceDeclinedAt && !record.anonymizedAt
  );
}

/**
 * How long after its departure ends the doctor's page still opens. A hold on
 * a trip that has sailed is rarely resolved by staff, so without a bound the
 * page, and every copy of its link, would open for ever (security review of
 * layer r5-3, F3). A day covers a late evening clinic on a multi-day trip's
 * last night; nothing after that needs the page.
 */
export const DOCTOR_PAGE_TRIP_GRACE_MS = DAY_MS;

/** Whether a held seat's departure is still close enough for the doctor's page to open. */
export function doctorPageWithinTrip(tripEndsAt: Date, now: Date): boolean {
  return now.getTime() < tripEndsAt.getTime() + DOCTOR_PAGE_TRIP_GRACE_MS;
}

/**
 * **A physician's "no" outranks every signature older than it, even once its
 * seat has been given a new link**, so a diver who did not clear can supply
 * a new waiver.
 *
 * Retiring a refusal (`retireMedicalRefusal`) supersedes the refused record so
 * the seat can carry a fresh release, and a superseded record is no longer an
 * {@link isUnresolvedMedicalHold}. Left there, sign-once would fall straight
 * back to whatever clean signature the diver gave *before* the disclosure, and
 * a seat would read Ready on a release the physician's answer already
 * overruled. So a refusal keeps counting as a hold by **time**, superseded or
 * not: only a signature newer than it — the fresh release, answered on its own
 * terms — stands over it.
 */
export function isStandingRefusal(record: WaiverRecord): boolean {
  return (
    record.status === "medical_review" &&
    Boolean(record.medicalClearanceDeclinedAt) &&
    !record.medicalClearedAt
  );
}

/**
 * **A referral no physician cleared, superseded or not** — what outranks every
 * signature older than it (glossary: Medical hold, H-20261006-medical-holds-every-departure).
 *
 * Superseding a record moves its hold off *a seat* so the seat can take a fresh
 * link (a rider's lapsed release, a retired refusal); it answers nothing. Only a
 * physician clearance, or a clean release signed after it, ends a hold, so a
 * superseded referral keeps counting by **time** exactly as a retired refusal
 * does ({@link isStandingRefusal}). {@link isUnresolvedMedicalHold} stays the
 * live-record question a seat asks of its own record.
 */
export function isUnclearedReferral(
  record: Pick<WaiverRecord, "status" | "medicalClearedAt">,
): boolean {
  return record.status === "medical_review" && !record.medicalClearedAt;
}

/** What outranks an older clean signature: any referral no physician cleared. */
export function outranksOlderSignatures(record: WaiverRecord): boolean {
  return isUnclearedReferral(record);
}

/**
 * **The imported releases a merge must set aside because a hold stands over
 * them**: clean `imported` signatures, still standing, dated
 * after a referral no physician cleared ({@link isUnclearedReferral}, superseded
 * or not), where at least one of the pair was moved by this merge.
 *
 * An import checks for a hold only as it writes. A contact row under another
 * email matches nobody, so it made a person with no hold and a release dated
 * the day of the import; merging that person into the diver who has the hold
 * puts the release newer than the referral, and {@link effectiveWaiverForBooking}
 * lets the newer clean signature stand. The merge keeps the hold governing by
 * setting such a release aside, the way a retired refusal's record is: the
 * record stays, only its standing goes. A signature the diver gave themselves
 * is never in this set, and neither is an imported one the hold already
 * outranks (a claimed date before the referral, a physician's clearance).
 *
 * `moved` names the records the merge moved onto this person; a pair that was
 * already together before it is the import's business, not the merge's.
 */
export function importedSignaturesOverHold(
  records: readonly WaiverRecord[],
  moved: ReadonlySet<string>,
): WaiverRecord[] {
  const referrals = records.filter((record) => isUnclearedReferral(record) && !record.anonymizedAt);
  return records.filter(
    (record) =>
      record.signatureMethod === "imported" &&
      isCleanCompletion(record) &&
      !record.supersededAt &&
      !record.anonymizedAt &&
      referrals.some(
        (referral) =>
          signatureTime(referral) < signatureTime(record) &&
          (moved.has(record.id) || moved.has(referral.id)),
      ),
  );
}

/**
 * A release the diver actually completed, with nothing outstanding on it.
 *
 * Two shapes qualify and they are the same evidence: a questionnaire that
 * flagged nothing (`completed`), and one that flagged something a physician has
 * since cleared. A cleared record is a signed release like any other — it
 * carries `signedName`, `signedAt`, `completedAt` and the answers themselves;
 * `medical_review` is where it was *parked*, not a different kind of signature.
 * Its `status` deliberately does not move on clearance, so the row still says
 * that this diver was once referred, and so the integrity seal over the signed
 * evidence stays valid.
 */
export function isCleanCompletion(record: WaiverRecord): boolean {
  if (record.status === "completed") return true;
  return record.status === "medical_review" && Boolean(record.medicalClearedAt);
}

/**
 * Whether a completed release still stands for a booking. It must be a clean
 * completion (never one parked in medical review), signed against the shop's
 * current material generation (a later material edit is different terms the
 * diver never agreed to), and inside the validity window. Display versions may
 * advance for a non-material correction without invalidating a signature.
 * Applied uniformly — to the
 * booking's own record and to any carried from another booking — so a signature
 * that is stale or against superseded terms is never treated as current, whoever
 * it was signed for. Fails closed on anything missing.
 *
 * An `imported` record (ADR 20260724-import-waiver-acceptance) is exempt from
 * the template-generation check: it was never signed against any version of this
 * shop's own template, only snapshotted against the current one for reference,
 * so comparing versions would always — and wrongly — read it as stale. Its
 * `signedAt` is the diver's real acceptance date at the prior shop, so the
 * validity window still ages it out exactly like any other signature.
 */
export function isCompletedWaiverCurrent(
  record: WaiverRecord,
  currentTemplateGeneration: number | null,
  now: Date = nowDate(),
): boolean {
  if (!isCleanCompletion(record)) return false;
  if (!isSignatureCurrent(record, currentTemplateGeneration, now)) return false;
  // A cleared referral ages on **two** clocks and stands only while both run.
  // The signature's is the ordinary one; the physician's evaluation has its own,
  // because a shop that records a two-year-old letter today has not established
  // anything for the next twelve months. Whichever expires first ends the
  // release.
  const evaluatedAt = clearanceEvaluatedAt(record);
  return !(evaluatedAt !== null && evaluatedAt + WAIVER_SIGNATURE_VALIDITY_MS <= now.getTime());
}

/**
 * The signature half of {@link isCompletedWaiverCurrent}, asking nothing of the
 * medical: given (signed or parked in medical review), not superseded, against
 * the shop's current material terms, and inside the validity window. Fails
 * closed on a missing signature time.
 */
function isSignatureCurrent(
  record: WaiverRecord,
  currentTemplateGeneration: number | null,
  now: Date,
): boolean {
  if (record.status !== "completed" && record.status !== "medical_review") return false;
  if (record.supersededAt) return false;
  if (
    record.signatureMethod !== "imported" &&
    currentTemplateGeneration !== null &&
    record.templateGeneration !== currentTemplateGeneration
  ) {
    return false;
  }
  const { signedAt } = record;
  if (!signedAt) return false;
  // A date the shop has not reached is not a signature yet, whoever wrote it
  //. The year runs from {@link signatureTime}, which a claimed
  // date can only move earlier.
  if (signedAt.getTime() > now.getTime() + SIGNATURE_FUTURE_TOLERANCE_MS) return false;
  // Nor is one dated past the moment the shop received it, at any instant a
  // reader passes: a roster read for a later departure passes that departure.
  if (
    record.completedAt &&
    signedAt.getTime() > record.completedAt.getTime() + SIGNATURE_FUTURE_TOLERANCE_MS
  ) {
    return false;
  }
  return signatureTime(record) + WAIVER_SIGNATURE_VALIDITY_MS > now.getTime();
}

/**
 * When the physician evaluated the diver, as an instant, or null on a record
 * nobody cleared.
 *
 * A calendar date has no clock in it, so it is read at UTC midnight — the same
 * convention `src/lib/time/calendar-date.ts` uses everywhere a day has to become a
 * point on a timeline. Half a day either way is immaterial against a 365-day
 * window, and picking the shop's zone here would make a release expire at a
 * different instant for the same paper depending on where it was filed.
 */
export function clearanceEvaluatedAt(record: WaiverRecord): number | null {
  if (!record.medicalClearedAt || !record.medicalClearanceEvaluatedOn) return null;
  const parsed = Date.parse(`${record.medicalClearanceEvaluatedOn}T00:00:00.000Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * **The instant a seat's release is measured at**: while the trip
 * has not started, the departure's end (its `endsAt`, whatever the trip's
 * length); once it is under way or over, `now`. A roster read the night before
 * must not call a release "Ready" that lapses before the boat is home, so both
 * clocks of a release (the signature's year and a cleared referral's physician
 * evaluation) run against the end of a trip still to come.
 *
 * Every door that asks "does this seat's release stand?" reads the same instant,
 * so a release that runs out before the trip is blocked on the roster **and**
 * can be signed again today: the readers (`listTripsReadiness`, the diver
 * record) and the re-sign doors (`issueWaiverRequest`, the paper path, a seat
 * claim) cannot disagree. Cards, payment and age do not use it: they keep their
 * own instants. Fail-closed by construction: the result is never before `now`,
 * and an unknown trip reads at `now`.
 */
export function waiverClockInstant(input: {
  now: Date;
  startsAt: Date | null;
  endsAt: Date | null;
}): Date {
  const { now, startsAt, endsAt } = input;
  if (!startsAt || startsAt.getTime() <= now.getTime()) return now;
  return endsAt !== null && endsAt.getTime() > startsAt.getTime() ? endsAt : startsAt;
}

/**
 * **A record as it stood at `at`**. Null when it was signed after
 * that instant: it did not exist yet. A supersession, a physician's clearance
 * or a physician's refusal recorded after `at` had not happened yet either, so
 * each reads as absent. The record itself comes back untouched when nothing
 * about it postdates `at`, which is every record a live reader sees.
 *
 * The departure log reads the roster as of the boat's cutoff through the same
 * resolution every live surface uses; this is what keeps a release signed next
 * season, or a referral cleared after the boat came home, out of that record.
 */
function recordAsOf(record: WaiverRecord, at: Date): WaiverRecord | null {
  // It existed once the shop had it: a date it claims cannot place it on an
  // earlier departure's record (an import run after the boat sailed, dated
  // before it).
  if (receivedTime(record) > at.getTime()) return null;
  const later = (stamp: Date | null | undefined) =>
    stamp ? stamp.getTime() > at.getTime() : false;
  if (
    !later(record.supersededAt) &&
    !later(record.medicalClearedAt) &&
    !later(record.medicalClearanceDeclinedAt)
  ) {
    return record;
  }
  const asOf = { ...record };
  if (later(record.supersededAt)) asOf.supersededAt = null;
  // A physician's answer recorded later had not been given: every field it
  // wrote goes with it, so nothing downstream names who recorded it.
  const clearedLater = later(record.medicalClearedAt);
  const declinedLater = later(record.medicalClearanceDeclinedAt);
  if (clearedLater) {
    asOf.medicalClearedAt = null;
    asOf.medicalClearedByPersonId = null;
    asOf.medicalClearanceDocumentUrl = null;
  }
  if (declinedLater) {
    asOf.medicalClearanceDeclinedAt = null;
    asOf.medicalClearanceDeclinedByPersonId = null;
  }
  if (!asOf.medicalClearedAt && !asOf.medicalClearanceDeclinedAt) {
    asOf.medicalClearanceEvaluatedOn = null;
    asOf.medicalClearancePhysicianName = null;
  }
  return asOf;
}

/**
 * {@link recordAsOf} over a list, dropping what did not exist yet. With no
 * `at`, the list as it is: only the departure log passes an instant, so a
 * live reader whose clock runs a moment behind a fresh write still sees it.
 */
function recordsAsOf(
  records: readonly WaiverRecord[],
  at: Date | undefined,
): readonly WaiverRecord[] {
  if (!at) return records;
  return records.flatMap((record) => {
    const asOf = recordAsOf(record, at);
    return asOf ? [asOf] : [];
  });
}

/** A seat's own record as it stood at `at`, or as it is with no `at`. */
function ownAsOf(record: WaiverRecord | null, at: Date | undefined): WaiverRecord | null {
  if (!record) return null;
  return at ? recordAsOf(record, at) : record;
}

/**
 * The single waiver record that governs a booking's readiness once the
 * sign-once rule is applied.
 *
 * Why, at length: `docs/engineering/code-notes/lib-waivers-waivers.md`, "effectiveWaiverForBooking".
 */
export function effectiveWaiverForBooking(input: {
  bookingWaiver: WaiverRecord | null;
  personSignedWaivers: readonly WaiverRecord[];
  currentTemplateVersion: number | null;
  now?: Date;
  /** Read every record as it stood then ({@link recordAsOf}); the departure log only. */
  asOf?: Date;
}): WaiverRecord | null {
  const now = input.now ?? nowDate();
  const own = ownAsOf(input.bookingWaiver, input.asOf);
  const personSignedWaivers = recordsAsOf(input.personSignedWaivers, input.asOf);
  if (own && isUnresolvedMedicalHold(own)) return own;

  const clean = [
    ...(own && isCompletedWaiverCurrent(own, input.currentTemplateVersion, now) ? [own] : []),
    ...personSignedWaivers.filter((record) =>
      isCompletedWaiverCurrent(record, input.currentTemplateVersion, now),
    ),
  ].sort((a, b) => signatureTime(b) - signatureTime(a))[0];

  const cleanTime = clean ? signatureTime(clean) : Number.NEGATIVE_INFINITY;
  const hold = personSignedWaivers
    .filter(outranksOlderSignatures)
    .filter((record) => signatureTime(record) >= cleanTime)
    .sort((a, b) => signatureTime(b) - signatureTime(a))[0];
  if (hold) return hold;

  if (clean) return clean;

  return own && !isCleanCompletion(own) ? own : null;
}

/**
 * **The release a rider's seat stands on** (H-20261009-rider-snorkeler-medical).
 *
 * A rider stays on the boat, so they are held to the shop's release and to
 * nothing in its medical. A record a referral parked, or a physician refused,
 * is still a signature the rider gave, and a hold never outranks an older
 * clean signature here the way it does for a seat in the water
 * ({@link effectiveWaiverForBooking}). Every other condition on the signature
 * stands: current terms, inside the year, not superseded. The newest such
 * signature wins; with none, the seat's own unsigned link drives the send
 * flow, and anything else signed but no longer current reads as nothing.
 *
 * Only `calculateReadiness` with a rider's seat reads the record this way
 * (`isHeldToMedical`); the record itself, and what every surface says about
 * it, is unchanged.
 */
export function effectiveReleaseForRiderSeat(input: {
  bookingWaiver: WaiverRecord | null;
  personSignedWaivers: readonly WaiverRecord[];
  currentTemplateVersion: number | null;
  now?: Date;
  /** As {@link effectiveWaiverForBooking}'s: the departure log only. */
  asOf?: Date;
}): WaiverRecord | null {
  const now = input.now ?? nowDate();
  const own = ownAsOf(input.bookingWaiver, input.asOf);
  const signed = [...(own ? [own] : []), ...recordsAsOf(input.personSignedWaivers, input.asOf)]
    .filter((record) => isSignatureCurrent(record, input.currentTemplateVersion, now))
    .sort((a, b) => signatureTime(b) - signatureTime(a))[0];
  if (signed) return signed;
  return own && own.status === "pending" ? own : null;
}

/**
 * **Whether a seat no release covers has one the diver signed and outlived.**
 *
 * True only where the seat's own resolution ({@link effectiveWaiverForBooking},
 * or {@link effectiveReleaseForRiderSeat} for a seat not held to the medical)
 * finds nothing, and the diver has a signature here that no longer stands:
 * aged past its year, a physician's evaluation aged past its own, given against
 * terms the shop has since changed, or superseded by a fresh link on another of
 * the diver's seats (the evidence carries that one only from the signer's own
 * seat, `listSignedWaiversByPerson`). A send on one seat never turns another
 * seat's lapse into "not sent". The same reading {@link shopWaiverStanding} gives
 * the diver record as `lapsed`.
 *
 * It names the blocker and nothing more. The seat is blocked whichever it is;
 * a lapsed signature asks the diver to sign again, where an unsent release asks
 * the shop to send one.
 */
export function releaseLapsedForBooking(input: {
  bookingWaiver: WaiverRecord | null;
  personSignedWaivers: readonly WaiverRecord[];
  currentTemplateVersion: number | null;
  /** False for a rider's seat (H-20261009-rider-snorkeler-medical); defaults to a seat in the water. */
  heldToMedical?: boolean;
  now?: Date;
  /** As {@link effectiveWaiverForBooking}'s: the departure log only. */
  asOf?: Date;
}): boolean {
  const heldToMedical = input.heldToMedical ?? true;
  const resolve = heldToMedical ? effectiveWaiverForBooking : effectiveReleaseForRiderSeat;
  if (resolve(input) !== null) return false;
  const signed = heldToMedical
    ? isCleanCompletion
    : (record: WaiverRecord) => record.status === "completed" || record.status === "medical_review";
  const records = [
    ...(input.bookingWaiver ? [input.bookingWaiver] : []),
    ...input.personSignedWaivers,
  ];
  return recordsAsOf(records, input.asOf).some(signed);
}

/** Why a seat's release does not stand: aged out already, or aging out before the trip. */
export type ReleaseLapse = "lapsed" | "before_trip";

/**
 * **Whether, and how, a seat's release has run out at the seat's trip**.
 * Null when the seat has no lapsed release to name (it stands,
 * or the diver never signed). `before_trip` is a release that still stands
 * today and runs out before the departure's end ({@link waiverClockInstant}):
 * the seat is blocked, but "lapsed" would be untrue, so the desk and the diver
 * read "runs out before the trip" and sign again now. `lapsed` is a release
 * that no longer stands today.
 */
export function releaseLapseForBooking(input: {
  bookingWaiver: WaiverRecord | null;
  personSignedWaivers: readonly WaiverRecord[];
  currentTemplateVersion: number | null;
  heldToMedical?: boolean;
  /** Real now, never the trip-scoped instant. */
  now: Date;
  /** As {@link effectiveWaiverForBooking}'s: the departure log only. */
  asOf?: Date;
  startsAt: Date | null;
  endsAt: Date | null;
}): ReleaseLapse | null {
  const at = waiverClockInstant(input);
  if (!releaseLapsedForBooking({ ...input, now: at })) return null;
  if (at.getTime() === input.now.getTime()) return "lapsed";
  const resolve =
    (input.heldToMedical ?? true) ? effectiveWaiverForBooking : effectiveReleaseForRiderSeat;
  return resolve(input) !== null ? "before_trip" : "lapsed";
}

/**
 * **Whether a signature a seat already holds no longer stands** at `at`: the
 * one test `issueWaiverRequest` and the paper path share, so a fresh link or a
 * paper copy is never refused as "already completed" for a release the roster
 * has blocked. A seat in the water reads a clean completion; a
 * rider's seat (H-20261009-rider-snorkeler-medical) reads only the signature's own clock. A pending link
 * is never "lapsed" here.
 */
export function bookingRecordLapsed(
  record: WaiverRecord,
  currentTemplateGeneration: number | null,
  at: Date,
  heldToMedical: boolean,
): boolean {
  return heldToMedical
    ? isCleanCompletion(record) && !isCompletedWaiverCurrent(record, currentTemplateGeneration, at)
    : (record.status === "completed" || record.status === "medical_review") &&
        !isSignatureCurrent(record, currentTemplateGeneration, at);
}
