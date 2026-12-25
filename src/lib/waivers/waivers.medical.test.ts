import { describe, expect, it } from "vitest";
import type { WaiverRecord } from "@/db/schema";
import { RSTC_QUESTIONNAIRE } from "./medical";
import {
  type MedicalWaiverMark,
  medicalWaiverMark,
  medicalWarningDays,
  overriddenReferral,
  overriddenReferralAt,
  overriddenRefusal,
  riderMedicalHold,
} from "./medical-mark";
import { shopWaiverStanding, waiverStanding } from "./waiver-records-standing";
import {
  effectiveReleaseForRiderSeat,
  effectiveWaiverForBooking,
  isCompletedWaiverCurrent,
  WAIVER_SIGNATURE_VALIDITY_MS,
} from "./waivers";
import { clear, completedWaiver, SIGN_NOW } from "./waivers.test-support";

describe("medical waiver mark", () => {
  const answers = { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} };

  it("marks a digital completion with its questionnaire date", () => {
    const signedAt = new Date(SIGN_NOW.getTime() - 60_000);
    expect(medicalWaiverMark(completedWaiver({ medicalAnswers: answers, signedAt }))).toEqual({
      at: signedAt,
      source: "digital",
      overriddenReferralAt: null,
      overriddenReferral: null,
      overriddenRefusal: null,
      clearance: null,
      guardian: null,
    });
  });

  it("marks a staff paper attestation distinctly, so it never reads as missing", () => {
    const signedAt = new Date(SIGN_NOW.getTime() - 60_000);
    expect(
      medicalWaiverMark(
        completedWaiver({
          medicalAnswers: null,
          signatureMethod: "in_person_attested",
          signedAt,
        }),
      ),
    ).toEqual({
      at: signedAt,
      source: "paper",
      overriddenReferralAt: null,
      overriddenReferral: null,
      overriddenRefusal: null,
      clearance: null,
      guardian: null,
    });
  });

  it("marks an imported acceptance distinctly, even though it carries no questionnaire", () => {
    const signedAt = new Date(SIGN_NOW.getTime() - 60_000);
    expect(
      medicalWaiverMark(
        completedWaiver({ medicalAnswers: null, signatureMethod: "imported", signedAt }),
      ),
    ).toEqual({
      at: signedAt,
      source: "imported",
      overriddenReferralAt: null,
      overriddenReferral: null,
      overriddenRefusal: null,
      clearance: null,
      guardian: null,
    });
  });

  it("surfaces nothing for an in-review, unrecognized, or absent record", () => {
    expect(
      medicalWaiverMark(completedWaiver({ status: "medical_review", medicalAnswers: answers })),
    ).toBeNull();
    // A completion with neither a questionnaire nor the paper method is unknown.
    expect(
      medicalWaiverMark(
        completedWaiver({ medicalAnswers: null, signatureMethod: "typed_consent" }),
      ),
    ).toBeNull();
    expect(medicalWaiverMark(null)).toBeNull();
  });

  it("surfaces nothing for a completion with no date at all", () => {
    expect(
      medicalWaiverMark(
        completedWaiver({ medicalAnswers: answers, signedAt: null, completedAt: null }),
      ),
    ).toBeNull();
  });

  it("falls back to completedAt when signedAt is somehow missing", () => {
    const completedAt = new Date(SIGN_NOW.getTime() - 5_000);
    expect(
      medicalWaiverMark(completedWaiver({ medicalAnswers: answers, signedAt: null, completedAt })),
    ).toEqual({
      at: completedAt,
      source: "digital",
      overriddenReferralAt: null,
      overriddenReferral: null,
      overriddenRefusal: null,
      clearance: null,
      guardian: null,
    });
  });
});

/**
 * **A physician clearance ends a medical hold**.
 *
 * The questionnaire refers a diver, the release parks in `medical_review`, and
 * readiness refuses to board them. A clearance recorded against *that record*
 * is the only thing that ends it — and it must end it everywhere the hold was
 * read, or the app disagrees with itself about whether a diver may board.
 */
describe("physician clearance", () => {
  const cleared = (overrides: Partial<WaiverRecord> = {}) =>
    completedWaiver({
      status: "medical_review",
      medicalClearedAt: new Date(SIGN_NOW.getTime() - 30_000),
      medicalClearedByPersonId: "staff-1",
      ...overrides,
    });

  it("makes a cleared referral stand as a current signature", () => {
    expect(isCompletedWaiverCurrent(cleared(), 1, SIGN_NOW)).toBe(true);
    // ...and an uncleared one still never does.
    expect(
      isCompletedWaiverCurrent(completedWaiver({ status: "medical_review" }), 1, SIGN_NOW),
    ).toBe(false);
  });

  it("still ages a cleared record out on the same 365-day clock", () => {
    const stale = cleared({
      signedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1),
      completedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1),
    });
    expect(isCompletedWaiverCurrent(stale, 1, SIGN_NOW)).toBe(false);
  });

  it("still refuses a cleared record signed against superseded terms", () => {
    expect(isCompletedWaiverCurrent(cleared(), 2, SIGN_NOW)).toBe(false);
  });

  it("reads the record as complete rather than held", () => {
    expect(waiverStanding(cleared())).toBe("signed");
    expect(waiverStanding(completedWaiver({ status: "medical_review" }))).toBe("medical_review");
  });

  it("stops the booking's own hold from blocking once it is cleared", () => {
    const own = cleared({ bookingId: "booking-1" });
    const effective = effectiveWaiverForBooking({
      bookingWaiver: own,
      personSignedWaivers: [own],
      currentTemplateVersion: 1,
      now: SIGN_NOW,
    });
    expect(waiverStanding(effective)).toBe("signed");
  });

  it("stops a carried hold from failing a clean signature closed", () => {
    // The rule this exercises is the sharp one: an unresolved disclosure made
    // *after* a clean signature invalidates it. A cleared one must not.
    const clean = completedWaiver({ id: "clean", bookingId: "booking-2" });
    const laterCleared = cleared({
      id: "held",
      bookingId: "booking-3",
      signedAt: new Date(SIGN_NOW.getTime() - 10_000),
      completedAt: new Date(SIGN_NOW.getTime() - 10_000),
    });
    const effective = effectiveWaiverForBooking({
      bookingWaiver: null,
      personSignedWaivers: [clean, laterCleared],
      currentTemplateVersion: 1,
      now: SIGN_NOW,
    });
    expect(waiverStanding(effective)).toBe("signed");
  });

  it("leaves the shop standing current rather than in review", () => {
    const status = shopWaiverStanding({
      personSignedWaivers: [cleared()],
      currentTemplateVersion: 1,
      now: SIGN_NOW,
    });
    expect(status.state).toBe("signed");
  });

  it("marks the medical as physician-cleared, dated by the clearance", () => {
    const clearedAt = new Date(SIGN_NOW.getTime() - 30_000);
    expect(medicalWaiverMark(cleared())).toEqual({
      at: clearedAt,
      source: "cleared",
      overriddenReferralAt: null,
      overriddenReferral: null,
      overriddenRefusal: null,
      // The record the clearance hangs on, and whether the physician's
      // evaluation itself is stored against it. The URL is
      // deliberately absent: this mark travels to the boat manifest, and
      // opening the file is a permission-gated route.
      clearance: { recordId: cleared().id, documentOnFile: false, fromDiver: false },
      guardian: null,
    });
    // The date is the clearance, not the signature: that is the day the
    // fitness question was actually answered.
    expect(medicalWaiverMark(cleared())?.at).not.toEqual(completedWaiver().signedAt);
  });

  it("dates the mark by the day staff recorded it when the evaluation day cannot be read", () => {
    const unread = cleared({ medicalClearanceEvaluatedOn: "2026-13-45" });
    expect(medicalWaiverMark(unread)?.at).toEqual(unread.medicalClearedAt);
  });

  it("still shows no medical mark for a hold nobody has cleared", () => {
    expect(medicalWaiverMark(completedWaiver({ status: "medical_review" }))).toBeNull();
  });

  it("never lets a superseded record be rescued by a clearance", () => {
    const dead = cleared({ supersededAt: SIGN_NOW });
    expect(isCompletedWaiverCurrent(dead, 1, SIGN_NOW)).toBe(false);
    const effective = effectiveWaiverForBooking({
      bookingWaiver: null,
      personSignedWaivers: [dead],
      currentTemplateVersion: 1,
      now: SIGN_NOW,
    });
    expect(effective).toBeNull();
  });
});

/**
 * **A physician's "no" a later clean signature stands over**: allowed, and warned about with the
 * refused record.
 */
describe("overriddenRefusal", () => {
  const refusal = (overrides: Partial<WaiverRecord> = {}) =>
    completedWaiver({
      id: "refusal",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 600_000),
      completedAt: new Date(SIGN_NOW.getTime() - 600_000),
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 500_000),
      supersededAt: new Date(SIGN_NOW.getTime() - 400_000),
      ...overrides,
    });
  const reSigned = (overrides: Partial<WaiverRecord> = {}) =>
    completedWaiver({
      id: "re-signed",
      medicalAnswers: { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} },
      signedAt: new Date(SIGN_NOW.getTime() - 60_000),
      completedAt: new Date(SIGN_NOW.getTime() - 60_000),
      ...overrides,
    });

  it("names the refused record a clean new release stands over, retired or not", () => {
    const expected = {
      recordId: "refusal",
      personId: "person-1",
      at: refusal().medicalClearanceDeclinedAt,
      evaluatedOn: null,
    };
    expect(overriddenRefusal(reSigned(), [refusal(), reSigned()])).toEqual(expected);
    expect(overriddenRefusal(reSigned(), [refusal({ supersededAt: null }), reSigned()])).toEqual(
      expected,
    );
    expect(medicalWaiverMark(reSigned(), [refusal(), reSigned()])?.overriddenRefusal).toEqual(
      expected,
    );
  });

  it("boards the diver on the new release, and warns once rather than twice", () => {
    const records = [refusal({ supersededAt: null }), reSigned()];
    const status = shopWaiverStanding({
      personSignedWaivers: records,
      currentTemplateVersion: 1,
      now: SIGN_NOW,
    });
    expect(status.state).toBe("signed");
    // The refusal is its own warning, never also an "unanswered referral".
    expect(status).toMatchObject({
      medical: { overriddenReferralAt: null, overriddenRefusal: { recordId: "refusal" } },
    });
  });

  it("carries the physician's own evaluation day when one was stored", () => {
    expect(
      overriddenRefusal(reSigned(), [
        refusal({ medicalClearanceEvaluatedOn: "2026-05-02" }),
        reSigned(),
      ])?.evaluatedOn,
    ).toBe("2026-05-02");
  });

  it("names the later recorded of two refusals evaluated on one day, in either order", () => {
    const sameDay = { medicalClearanceEvaluatedOn: "2026-05-02" } as const;
    const first = refusal({
      ...sameDay,
      id: "first",
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 550_000),
    });
    const second = refusal({ ...sameDay, id: "second" });
    for (const pair of [
      [first, second],
      [second, first],
    ]) {
      expect(overriddenRefusal(reSigned(), [...pair, reSigned()])?.recordId).toBe("second");
    }
  });

  it("names the newest of several refusals", () => {
    const older = refusal({
      id: "older",
      signedAt: new Date(SIGN_NOW.getTime() - 900_000),
      completedAt: new Date(SIGN_NOW.getTime() - 900_000),
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 800_000),
    });
    expect(overriddenRefusal(reSigned(), [older, refusal(), reSigned()])?.recordId).toBe("refusal");
    expect(overriddenRefusal(reSigned(), [refusal(), older, reSigned()])?.recordId).toBe("refusal");
  });

  it("names the first on file of two refusals decided at the same moment", () => {
    const twin = refusal({ id: "twin" });
    expect(overriddenRefusal(reSigned(), [refusal(), twin, reSigned()])?.recordId).toBe("refusal");
    expect(overriddenRefusal(reSigned(), [twin, refusal(), reSigned()])?.recordId).toBe("twin");
  });

  it("says nothing once a physician cleared a release signed after the refusal", () => {
    const cleared = completedWaiver({
      id: "cleared",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 300_000),
      completedAt: new Date(SIGN_NOW.getTime() - 300_000),
      medicalClearedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    expect(overriddenRefusal(cleared, [refusal(), cleared])).toBeNull();
    expect(overriddenRefusal(reSigned(), [refusal(), cleared, reSigned()])).toBeNull();
  });

  it("says nothing about a refusal signed after the standing release", () => {
    const later = refusal({
      signedAt: new Date(SIGN_NOW.getTime() - 10_000),
      completedAt: new Date(SIGN_NOW.getTime() - 10_000),
    });
    expect(overriddenRefusal(reSigned(), [reSigned(), later])).toBeNull();
  });

  const [cardiacId, earsId] = RSTC_QUESTIONNAIRE.questions
    .filter((question) => question.referral)
    .map((question) => question.id);
  const flagging = (...ids: string[]) => ({
    ...clear,
    responses: { ...clear.responses, ...Object.fromEntries(ids.map((id) => [id, true])) },
  });

  it("keeps warning when a later clearance was about a different question", () => {
    // A cardiologist's "no", then an ENT clearing ears: not an answer to it.
    const cardiacNo = refusal({ medicalAnswers: flagging(cardiacId) });
    const earsYes = completedWaiver({
      id: "ears-yes",
      status: "medical_review",
      medicalAnswers: flagging(earsId),
      signedAt: new Date(SIGN_NOW.getTime() - 300_000),
      completedAt: new Date(SIGN_NOW.getTime() - 300_000),
      medicalClearedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    expect(overriddenRefusal(earsYes, [cardiacNo, earsYes])?.recordId).toBe("refusal");
    expect(overriddenRefusal(reSigned(), [cardiacNo, earsYes, reSigned()])?.recordId).toBe(
      "refusal",
    );
    // A clearance that covered the refused question too does answer it.
    const bothYes = completedWaiver({
      ...earsYes,
      id: "both-yes",
      medicalAnswers: flagging(cardiacId, earsId),
    });
    expect(overriddenRefusal(bothYes, [cardiacNo, bothYes])).toBeNull();
  });

  it("orders a yes against a no by when the physician answered, not when it was signed", () => {
    // The older referral was refused after the newer one was cleared.
    const lateNo = refusal({
      medicalClearanceEvaluatedOn: "2026-07-10",
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 100_000),
    });
    const earlyYes = completedWaiver({
      id: "early-yes",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 300_000),
      completedAt: new Date(SIGN_NOW.getTime() - 300_000),
      medicalClearedAt: new Date(SIGN_NOW.getTime() - 200_000),
      medicalClearanceEvaluatedOn: "2026-07-01",
    });
    expect(overriddenRefusal(earlyYes, [lateNo, earlyYes])).toEqual({
      recordId: "refusal",
      personId: "person-1",
      at: lateNo.medicalClearanceDeclinedAt,
      evaluatedOn: "2026-07-10",
    });
  });

  it("lets a clearance a fresh link superseded still answer a refusal, only when decided after it and on its questions", () => {
    // A clean signature a fresh link replaced stays in the evidence
    // (`listSignedWaiversByPerson`), so a superseded clearance is read too: a
    // physician's later "yes" is no less an answer for its seat taking a link.
    const supersededYes = (overrides: Partial<WaiverRecord> = {}) =>
      completedWaiver({
        id: "superseded-yes",
        status: "medical_review",
        signedAt: new Date(SIGN_NOW.getTime() - 300_000),
        completedAt: new Date(SIGN_NOW.getTime() - 300_000),
        medicalClearedAt: new Date(SIGN_NOW.getTime() - 200_000),
        supersededAt: new Date(SIGN_NOW.getTime() - 100_000),
        ...overrides,
      });
    expect(overriddenRefusal(reSigned(), [refusal(), supersededYes(), reSigned()])).toBeNull();

    // Decided before the "no": not an answer to it.
    const earlyYes = supersededYes({ medicalClearanceEvaluatedOn: "2026-07-01" });
    const lateNo = refusal({ medicalClearanceEvaluatedOn: "2026-07-10" });
    expect(overriddenRefusal(reSigned(), [lateNo, earlyYes, reSigned()])?.recordId).toBe("refusal");

    // About another question: not an answer to it either.
    const cardiacNo = refusal({ medicalAnswers: flagging(cardiacId) });
    const earsYes = supersededYes({ medicalAnswers: flagging(earsId) });
    expect(overriddenRefusal(reSigned(), [cardiacNo, earsYes, reSigned()])?.recordId).toBe(
      "refusal",
    );
  });

  it("names the last refusal decided, whichever order the records arrive in", () => {
    const newer = refusal({
      id: "refusal-newer",
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 450_000),
    });
    for (const records of [
      [refusal(), newer, reSigned()],
      [newer, refusal(), reSigned()],
    ]) {
      expect(overriddenRefusal(reSigned(), records)?.recordId).toBe("refusal-newer");
    }
  });

  it("keeps the first listed of two refusals decided at the same moment", () => {
    const twin = refusal({ id: "refusal-twin" });
    expect(overriddenRefusal(reSigned(), [refusal(), twin, reSigned()])?.recordId).toBe("refusal");
  });

  it("says nothing for a diver no physician refused, or with no clean release", () => {
    expect(overriddenRefusal(reSigned(), [reSigned()])).toBeNull();
    expect(overriddenRefusal(null, [refusal()])).toBeNull();
    expect(overriddenRefusal(refusal(), [refusal()])).toBeNull();
  });
});

/**
 * **A referral nobody ever answered, with a clean signature standing over it**.
 *
 * The hole is the symmetric half of a rule that is right in one direction: a
 * disclosure made *at or after* the last clean signature invalidates it, and a
 * clean signature made *after* a disclosure ends the hold. So a diver referred
 * to a physician can simply be sent a fresh link, answer "no" to everything,
 * and board — with no doctor anywhere in it.
 *
 * These pin the reproduction and the mark that makes it visible. It still
 * clears by decision: the owner kept the override (amending H-20261007-after-physician-says-no),
 * matching what a clean release does after a
 * physician's "no", and every surface warns with a link back to the referral.
 */
describe("a referral a later clean signature stood over", () => {
  const referral = () =>
    completedWaiver({
      id: "referral",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 600_000),
      completedAt: new Date(SIGN_NOW.getTime() - 600_000),
    });
  /** A referral a physician answered — the legitimate exit. */
  const cleared = (overrides: Partial<WaiverRecord> = {}) =>
    completedWaiver({
      status: "medical_review",
      medicalClearedAt: new Date(SIGN_NOW.getTime() - 30_000),
      medicalClearedByPersonId: "staff-1",
      ...overrides,
    });
  const reSigned = () =>
    completedWaiver({
      id: "re-signed",
      medicalAnswers: { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} },
      signedAt: new Date(SIGN_NOW.getTime() - 60_000),
      completedAt: new Date(SIGN_NOW.getTime() - 60_000),
    });

  it("still clears the diver — the reproduction, kept by decision", () => {
    // Refusing this would strand a diver who mis-tapped question 3 until a
    // doctor writes a letter. The owner ruled it stands; what
    // changes is that nobody has to notice it by accident.
    expect(
      shopWaiverStanding({
        personSignedWaivers: [referral(), reSigned()],
        currentTemplateVersion: 1,
        now: SIGN_NOW,
      }).state,
    ).toBe("signed");
    expect(
      effectiveWaiverForBooking({
        bookingWaiver: null,
        personSignedWaivers: [referral(), reSigned()],
        currentTemplateVersion: 1,
        now: SIGN_NOW,
      })?.id,
    ).toBe("re-signed");
  });

  it("names the referral the standing signature replaced", () => {
    const at = overriddenReferralAt(reSigned(), [referral(), reSigned()]);
    expect(at).toEqual(referral().signedAt);
    const status = shopWaiverStanding({
      personSignedWaivers: [referral(), reSigned()],
      currentTemplateVersion: 1,
      now: SIGN_NOW,
    });
    expect(status).toMatchObject({
      state: "signed",
      medical: { source: "digital", overriddenReferralAt: referral().signedAt },
    });
  });

  it("names the referral's own record, so the warning can link to it (issue #2195)", () => {
    expect(overriddenReferral(reSigned(), [referral(), reSigned()])).toEqual({
      recordId: "referral",
      personId: "person-1",
      at: referral().signedAt,
    });
    expect(medicalWaiverMark(reSigned(), [referral(), reSigned()])).toMatchObject({
      overriddenReferralAt: referral().signedAt,
      overriddenReferral: { recordId: "referral", personId: "person-1" },
    });
    expect(overriddenReferral(reSigned(), [reSigned()])).toBeNull();
  });

  it("says nothing when the referral is the one that was cleared", () => {
    // `cleared()` is a referral a physician answered. It is the same record, so
    // there is no *other* hold behind it and nothing to warn about.
    expect(overriddenReferralAt(cleared(), [cleared()])).toBeNull();
    expect(medicalWaiverMark(cleared(), [cleared()])?.overriddenReferralAt).toBeNull();
  });

  it("says nothing for a diver who was never referred", () => {
    expect(overriddenReferralAt(reSigned(), [reSigned()])).toBeNull();
    expect(
      shopWaiverStanding({
        personSignedWaivers: [reSigned()],
        currentTemplateVersion: 1,
        now: SIGN_NOW,
      }),
    ).toMatchObject({ medical: { overriddenReferralAt: null } });
  });

  it("says nothing about a hold that is winning anyway", () => {
    // A referral at or *after* the last clean signature blocks outright — that
    // is the fail-closed half, and a block is not something to warn about.
    const laterReferral = completedWaiver({
      id: "later-referral",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 10_000),
      completedAt: new Date(SIGN_NOW.getTime() - 10_000),
    });
    expect(overriddenReferralAt(reSigned(), [reSigned(), laterReferral])).toBeNull();
    expect(
      shopWaiverStanding({
        personSignedWaivers: [reSigned(), laterReferral],
        currentTemplateVersion: 1,
        now: SIGN_NOW,
      }).state,
    ).toBe("medical_review");
  });

  it("ignores a referral somebody has since cleared", () => {
    // Cleared is resolved. Only an *unresolved* hold is worth a crew's attention.
    const resolvedReferral = cleared({
      id: "resolved-referral",
      signedAt: new Date(SIGN_NOW.getTime() - 600_000),
      completedAt: new Date(SIGN_NOW.getTime() - 600_000),
    });
    expect(overriddenReferralAt(reSigned(), [resolvedReferral, reSigned()])).toBeNull();
  });

  const [heartId, earId] = RSTC_QUESTIONNAIRE.questions
    .filter((question) => question.referral)
    .map((question) => question.id);
  const flags = (...ids: string[]) => ({
    ...clear,
    responses: { ...clear.responses, ...Object.fromEntries(ids.map((id) => [id, true])) },
  });

  it("says nothing once a physician cleared a later referral on the same questions", () => {
    // Without this the record read "stood over a referral" beside "Cleared
    // by physician" for one diver: the clearance answered both disclosures.
    const heartReferral = completedWaiver({
      id: "referral",
      status: "medical_review",
      medicalAnswers: flags(heartId),
      signedAt: new Date(SIGN_NOW.getTime() - 600_000),
      completedAt: new Date(SIGN_NOW.getTime() - 600_000),
    });
    const heartCleared = cleared({
      id: "heart-cleared",
      medicalAnswers: flags(heartId),
      signedAt: new Date(SIGN_NOW.getTime() - 300_000),
      completedAt: new Date(SIGN_NOW.getTime() - 300_000),
      medicalClearanceEvaluatedOn: "2026-07-18",
    });
    expect(overriddenReferral(heartCleared, [heartReferral, heartCleared])).toBeNull();
    expect(overriddenReferral(reSigned(), [heartReferral, heartCleared, reSigned()])).toBeNull();
    expect(medicalWaiverMark(heartCleared, [heartReferral, heartCleared])).toMatchObject({
      source: "cleared",
      overriddenReferral: null,
    });
  });

  it("still names the referral when the clearance was about another question, or came before it", () => {
    const heartReferral = completedWaiver({
      id: "referral",
      status: "medical_review",
      medicalAnswers: flags(heartId),
      signedAt: new Date(SIGN_NOW.getTime() - 600_000),
      completedAt: new Date(SIGN_NOW.getTime() - 600_000),
    });
    // An ENT clearing ears says nothing about the heart.
    const earCleared = cleared({
      id: "ear-cleared",
      medicalAnswers: flags(earId),
      signedAt: new Date(SIGN_NOW.getTime() - 300_000),
      completedAt: new Date(SIGN_NOW.getTime() - 300_000),
      medicalClearanceEvaluatedOn: "2026-07-18",
    });
    expect(overriddenReferral(earCleared, [heartReferral, earCleared])?.recordId).toBe("referral");
    // A clearance a physician gave before the diver disclosed again is not an
    // answer to the new disclosure, whatever it covered.
    const oldClearance = cleared({
      id: "old-clearance",
      medicalAnswers: flags(heartId),
      signedAt: new Date("2026-06-01T12:00:00.000Z"),
      completedAt: new Date("2026-06-01T12:00:00.000Z"),
      medicalClearanceEvaluatedOn: "2026-06-03",
      medicalClearedAt: new Date("2026-06-04T12:00:00.000Z"),
    });
    expect(
      overriddenReferral(reSigned(), [oldClearance, heartReferral, reSigned()])?.recordId,
    ).toBe("referral");
  });
});

/**
 * The two dates a crew reads beside a medical warning, as calendar days in the
 * shop's zone: the physician's evaluation day for
 * a refusal, falling back to when staff recorded it, and the referral's day.
 */
describe("medicalWarningDays", () => {
  const mark = (overrides: Partial<MedicalWaiverMark>): MedicalWaiverMark => ({
    at: new Date("2026-07-01T15:00:00.000Z"),
    source: "digital",
    overriddenReferralAt: null,
    overriddenReferral: null,
    overriddenRefusal: null,
    clearance: null,
    guardian: null,
    ...overrides,
  });

  it("says nothing for a mark with neither warning, or no mark", () => {
    expect(medicalWarningDays(mark({}), "America/New_York")).toEqual({});
    expect(medicalWarningDays(null, "America/New_York")).toEqual({});
    expect(medicalWarningDays(undefined, "America/New_York")).toEqual({});
  });

  it("dates a refusal by the physician's evaluation, not by when it was typed in", () => {
    const refusal = {
      recordId: "r",
      personId: "p",
      at: new Date("2026-05-20T13:00:00.000Z"),
      evaluatedOn: "2026-05-02" as const,
    };
    expect(medicalWarningDays(mark({ overriddenRefusal: refusal }), "America/New_York")).toEqual({
      refusedOn: "2026-05-02",
    });
  });

  it("falls back to the shop's day the refusal was recorded", () => {
    // 01:00 UTC on May 3 is still May 2 in Miami.
    const refusal = {
      recordId: "r",
      personId: "p",
      at: new Date("2026-05-03T01:00:00.000Z"),
      evaluatedOn: null,
    };
    expect(medicalWarningDays(mark({ overriddenRefusal: refusal }), "America/New_York")).toEqual({
      refusedOn: "2026-05-02",
    });
  });

  it("dates a referral by the shop's day", () => {
    expect(
      medicalWarningDays(
        mark({ overriddenReferralAt: new Date("2026-06-11T02:00:00.000Z") }),
        "America/New_York",
      ),
    ).toEqual({ referredOn: "2026-06-10" });
  });
});

/**
 * **What the crew reads for a rider boarding past a medical** (H-20261009-rider-snorkeler-medical):
 * never a blocker, always a warning.
 */
describe("riderMedicalHold", () => {
  it("names a physician's no on the rider's own release, by the evaluation day", () => {
    const refused = completedWaiver({
      status: "medical_review",
      medicalClearanceDeclinedAt: SIGN_NOW,
      medicalClearanceEvaluatedOn: "2026-07-01",
    });
    expect(riderMedicalHold(refused, [refused])).toEqual({
      kind: "not_cleared",
      at: SIGN_NOW,
      evaluatedOn: "2026-07-01",
    });
  });

  it("gives the crew the refusal's day, riding only", () => {
    expect(
      medicalWarningDays(null, "UTC", {
        kind: "not_cleared",
        at: SIGN_NOW,
        evaluatedOn: "2026-07-01",
      }),
    ).toEqual({ ridingNotClearedOn: "2026-07-01" });
  });

  it("reads the rider's own release when the list of signed records leaves it out", () => {
    const refused = completedWaiver({
      status: "medical_review",
      medicalClearanceDeclinedAt: SIGN_NOW,
    });
    expect(riderMedicalHold(refused, [])).toEqual({
      kind: "not_cleared",
      at: SIGN_NOW,
      evaluatedOn: null,
    });
  });

  it("names an open referral, and a no on an earlier release outranks it", () => {
    const referral = completedWaiver({ id: "referral", status: "medical_review" });
    expect(riderMedicalHold(referral, [referral])?.kind).toBe("referral");
    const earlierNo = completedWaiver({
      id: "earlier-no",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 100_000),
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 50_000),
    });
    expect(riderMedicalHold(referral, [referral, earlierNo])?.kind).toBe("not_cleared");
  });

  it("names a retired refusal signed after the clean release the rider stands on", () => {
    const s1 = completedWaiver({
      id: "s1-clean",
      signedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    const s2 = completedWaiver({
      id: "s2-refused",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 100_000),
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 50_000),
      medicalClearanceEvaluatedOn: "2026-07-01",
      supersededAt: SIGN_NOW,
    });
    // The rider path skips the retired "no" and stands on the clean release.
    const release = effectiveReleaseForRiderSeat({
      bookingWaiver: null,
      personSignedWaivers: [s1, s2],
      currentTemplateVersion: 1,
      now: SIGN_NOW,
    });
    expect(release?.id).toBe("s1-clean");
    expect(overriddenRefusal(release, [s1, s2])).toBeNull();
    expect(riderMedicalHold(release, [s1, s2])).toMatchObject({
      kind: "not_cleared",
      evaluatedOn: "2026-07-01",
    });
  });

  it("leaves an earlier refusal under a clean release to the ordinary warning", () => {
    const earlierNo = completedWaiver({
      id: "earlier-no",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 200_000),
      medicalClearanceDeclinedAt: new Date(SIGN_NOW.getTime() - 150_000),
    });
    const clean = completedWaiver({ id: "clean" });
    expect(riderMedicalHold(clean, [earlierNo, clean])).toBeNull();
    expect(overriddenRefusal(clean, [earlierNo, clean])).not.toBeNull();
  });

  it("says nothing for a clean release or none", () => {
    expect(riderMedicalHold(completedWaiver({}), [])).toBeNull();
    expect(riderMedicalHold(null, [])).toBeNull();
  });

  it("dates the riding-only warning in the shop's zone", () => {
    const referral = completedWaiver({
      status: "medical_review",
      signedAt: new Date("2026-07-02T02:00:00.000Z"),
    });
    expect(
      medicalWarningDays(null, "America/New_York", riderMedicalHold(referral, [referral])),
    ).toEqual({ ridingReferredOn: "2026-07-01" });
  });
});
