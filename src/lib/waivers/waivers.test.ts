import { describe, expect, it } from "vitest";
import type { WaiverRecord } from "@/db/schema";
import type { GuardianSigner } from "@/lib/people/guardian";
import { nowMs } from "@/lib/time/clock";
import { aWaiverRecord } from "@/test/waiver-record";
import { RSTC_QUESTIONNAIRE } from "./medical";
import { medicalWaiverMark } from "./medical-mark";
import { localTypedConsentProvider, namesakeAttestationProvider } from "./signatures";
import { shopWaiverStanding, waiverStanding } from "./waiver-records-standing";
import {
  DEFAULT_WAIVER_BODY,
  effectiveReleaseForRiderSeat,
  effectiveWaiverForBooking,
  isCleanCompletion,
  isCompletedWaiverCurrent,
  isSampleRelease,
  isUnresolvedMedicalHold,
  needsMedicalReview,
  releaseLapsedForBooking,
  WAIVER_SIGNATURE_VALIDITY_MS,
} from "./waivers";
import { clear, completedWaiver, SIGN_NOW } from "./waivers.test-support";

const firstReferralId = RSTC_QUESTIONNAIRE.questions.find((q) => q.referral)?.id ?? "";

describe("a release read without a moment named", () => {
  const signedAt = new Date(nowMs() - 60_000);
  const lapsedAt = new Date(nowMs() - WAIVER_SIGNATURE_VALIDITY_MS);
  const read = { personSignedWaivers: [], currentTemplateVersion: 1 };

  it("is measured at the present, for a diver and a rider", () => {
    const current = completedWaiver({ signedAt, completedAt: signedAt });
    const lapsed = completedWaiver({ signedAt: lapsedAt, completedAt: lapsedAt });
    for (const effective of [effectiveWaiverForBooking, effectiveReleaseForRiderSeat]) {
      expect(effective({ ...read, bookingWaiver: current })).toBe(current);
      expect(effective({ ...read, bookingWaiver: lapsed })).toBeNull();
    }
  });
});

describe("waiver domain rules", () => {
  it("fails medical readiness closed when any referral answer is yes", () => {
    expect(needsMedicalReview(clear)).toBe(false);
    expect(
      needsMedicalReview({ ...clear, responses: { ...clear.responses, [firstReferralId]: true } }),
    ).toBe(true);
    // Unknown questionnaire with a yes fails closed.
    expect(
      needsMedicalReview({
        questionnaireId: "unknown",
        questionnaireVersion: 1,
        responses: { x: true },
      }),
    ).toBe(true);
  });

  it("requires both a real typed name and affirmative consent", () => {
    expect(localTypedConsentProvider.capture({ signerName: "A", agreed: true })).toBeNull();
    expect(
      localTypedConsentProvider.capture({ signerName: "Nora Quinn", agreed: false }),
    ).toBeNull();
    expect(
      localTypedConsentProvider.capture({ signerName: "  Nora Quinn  ", agreed: true }),
    ).toMatchObject({
      method: "typed_consent",
      signerName: "Nora Quinn",
    });
  });

  /**
   * The namesake co-signature's own provider: the same shape and
   * the same two refusals as the attestation it sits beside, distinguished
   * only by the method it writes — which is the whole of what it is for, since
   * nothing branches on the value except the seal and the export bundle.
   */
  it("captures a namesake co-signature under its own method", () => {
    expect(namesakeAttestationProvider.capture({ signerName: "A", agreed: true })).toBeNull();
    expect(
      namesakeAttestationProvider.capture({ signerName: "Nora Quinn", agreed: false }),
    ).toBeNull();
    expect(
      namesakeAttestationProvider.capture({ signerName: "  Nora Quinn  ", agreed: true }),
    ).toMatchObject({
      method: "in_person_attested_namesake",
      signerName: "Nora Quinn",
    });
  });

  it("reads an unsigned release as awaiting its signature: it has no clock of its own", () => {
    expect(waiverStanding(aWaiverRecord({ status: "pending" }))).toBe("awaiting_signature");
  });
});

describe("waiver signature currency", () => {
  it("stands only for a clean, current-version, in-window completion", () => {
    expect(isCompletedWaiverCurrent(completedWaiver(), 1, SIGN_NOW)).toBe(true);
    // A shop edit bumps the version: old terms no longer count.
    expect(isCompletedWaiverCurrent(completedWaiver(), 2, SIGN_NOW)).toBe(false);
    // No current template to compare against skips the version gate.
    expect(isCompletedWaiverCurrent(completedWaiver(), null, SIGN_NOW)).toBe(true);
    // Medical-review and superseded records never stand.
    expect(
      isCompletedWaiverCurrent(completedWaiver({ status: "medical_review" }), 1, SIGN_NOW),
    ).toBe(false);
    expect(isCompletedWaiverCurrent(completedWaiver({ supersededAt: SIGN_NOW }), 1, SIGN_NOW)).toBe(
      false,
    );
  });

  it("ages out one validity window after signing", () => {
    const signedAt = new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1);
    const stale = completedWaiver({ signedAt, completedAt: signedAt });
    expect(isCompletedWaiverCurrent(stale, 1, SIGN_NOW)).toBe(false);
    const justInside = completedWaiver({
      signedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS + 1000),
    });
    expect(isCompletedWaiverCurrent(justInside, 1, SIGN_NOW)).toBe(true);
  });

  it("stands today and not on a departure three weeks out, when the year runs out between", () => {
    const signedAt = new Date(
      SIGN_NOW.getTime() + 14 * 24 * 60 * 60 * 1000 - WAIVER_SIGNATURE_VALIDITY_MS,
    );
    const release = completedWaiver({ signedAt, completedAt: signedAt });
    const departure = new Date(SIGN_NOW.getTime() + 21 * 24 * 60 * 60 * 1000);
    expect(isCompletedWaiverCurrent(release, 1, SIGN_NOW)).toBe(true);
    expect(isCompletedWaiverCurrent(release, 1, departure)).toBe(false);
  });

  it("exempts an imported record from the template-version check, but not the age check", () => {
    // Signed against a template version DiveDay never issued — the version
    // gate would always (wrongly) read this as stale if it applied.
    const imported = completedWaiver({ signatureMethod: "imported", templateVersion: 0 });
    expect(isCompletedWaiverCurrent(imported, 1, SIGN_NOW)).toBe(true);
    expect(isCompletedWaiverCurrent(imported, 999, SIGN_NOW)).toBe(true);
    // The real acceptance date still ages it out exactly like any other.
    const staleImported = completedWaiver({
      signatureMethod: "imported",
      templateVersion: 0,
      signedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1),
    });
    expect(isCompletedWaiverCurrent(staleImported, 1, SIGN_NOW)).toBe(false);
    // Medical-review and superseded still short-circuit an imported record too.
    expect(
      isCompletedWaiverCurrent(
        completedWaiver({ signatureMethod: "imported", status: "medical_review" }),
        1,
        SIGN_NOW,
      ),
    ).toBe(false);
  });
});

describe("effective waiver (sign once per diver)", () => {
  const args = (over: Partial<Parameters<typeof effectiveWaiverForBooking>[0]>) => ({
    bookingWaiver: null,
    personSignedWaivers: [],
    currentTemplateVersion: 1,
    now: SIGN_NOW,
    ...over,
  });

  it("carries a current completed release onto a booking with no signature", () => {
    const carried = completedWaiver({ bookingId: "other-booking" });
    const effective = effectiveWaiverForBooking(args({ personSignedWaivers: [carried] }));
    expect(effective).toBe(carried);
    expect(waiverStanding(effective)).toBe("signed");
  });

  it("does not carry a stale or wrong-version release — the booking still needs one", () => {
    const staleVersion = completedWaiver({
      templateVersion: 0,
      templateGeneration: 0,
      bookingId: "other",
    });
    expect(effectiveWaiverForBooking(args({ personSignedWaivers: [staleVersion] }))).toBeNull();
    // Falls through to none, so staff are prompted to send a fresh link.
    expect(
      waiverStanding(effectiveWaiverForBooking(args({ personSignedWaivers: [staleVersion] }))),
    ).toBe("none");
  });

  it("keeps the booking's own medical-review record over a carried clean waiver", () => {
    const ownReview = completedWaiver({ status: "medical_review", bookingId: "booking-1" });
    const carried = completedWaiver({ bookingId: "other" });
    const effective = effectiveWaiverForBooking(
      args({ bookingWaiver: ownReview, personSignedWaivers: [carried] }),
    );
    expect(effective).toBe(ownReview);
    expect(waiverStanding(effective)).toBe("medical_review");
  });

  it("satisfies a booking whose own link is still pending once a valid release exists", () => {
    const pending = aWaiverRecord({
      status: "pending",
    });
    const carried = completedWaiver({ bookingId: "other" });
    const effective = effectiveWaiverForBooking(
      args({ bookingWaiver: pending, personSignedWaivers: [carried] }),
    );
    expect(effective).toBe(carried);
  });

  it("picks the most recently signed release when several are on file", () => {
    const older = completedWaiver({
      id: "older",
      signedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    const newer = completedWaiver({ id: "newer", signedAt: new Date(SIGN_NOW.getTime() - 10_000) });
    const effective = effectiveWaiverForBooking(args({ personSignedWaivers: [older, newer] }));
    expect(effective?.id).toBe("newer");
  });

  it("does not let a clean signature carry a diver past a newer medical hold", () => {
    const cleanJan = completedWaiver({
      id: "clean-jan",
      bookingId: "a",
      signedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    const holdJun = completedWaiver({
      id: "hold-jun",
      bookingId: "c",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 50_000),
      completedAt: new Date(SIGN_NOW.getTime() - 50_000),
    });
    // Booking D has no record of its own; the clean January signature would
    // carry, but the unresolved June hold is newer, so it must block instead.
    const effective = effectiveWaiverForBooking(args({ personSignedWaivers: [cleanJan, holdJun] }));
    expect(effective?.id).toBe("hold-jun");
    expect(waiverStanding(effective)).toBe("medical_review");
  });

  it("lets a clean signature made after a hold supersede it", () => {
    const holdOld = completedWaiver({
      id: "hold-old",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 200_000),
      completedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    const cleanNew = completedWaiver({
      id: "clean-new",
      signedAt: new Date(SIGN_NOW.getTime() - 10_000),
    });
    const effective = effectiveWaiverForBooking(args({ personSignedWaivers: [holdOld, cleanNew] }));
    expect(effective?.id).toBe("clean-new");
  });

  it("stops trusting the booking's own signature once it ages out or the release changes", () => {
    const staleOwn = completedWaiver({
      id: "own-stale",
      signedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1),
      completedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1),
    });
    expect(effectiveWaiverForBooking(args({ bookingWaiver: staleOwn }))).toBeNull();

    const oldVersionOwn = completedWaiver({
      id: "own-v0",
      templateVersion: 0,
      templateGeneration: 0,
    });
    expect(effectiveWaiverForBooking(args({ bookingWaiver: oldVersionOwn }))).toBeNull();

    // A current own signature still stands.
    const currentOwn = completedWaiver({ id: "own-current" });
    expect(effectiveWaiverForBooking(args({ bookingWaiver: currentOwn }))?.id).toBe("own-current");
  });
});

/**
 * **A signed release that ran out is not one nobody sent** (dive-domain review
 * of the test-suite layer 1). Both block; the words and the fix differ, so the
 * engine needs to know which it is.
 */
describe("releaseLapsedForBooking", () => {
  const lapsedAt = new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1);
  const lapsed = completedWaiver({ signedAt: lapsedAt, completedAt: lapsedAt });
  const resolve = (overrides: Partial<Parameters<typeof releaseLapsedForBooking>[0]>) =>
    releaseLapsedForBooking({
      bookingWaiver: null,
      personSignedWaivers: [],
      currentTemplateVersion: 1,
      now: SIGN_NOW,
      ...overrides,
    });

  it("is false for a diver who never signed here", () => {
    expect(resolve({})).toBe(false);
  });

  it("is true for a release signed on this booking that aged past its year", () => {
    expect(resolve({ bookingWaiver: lapsed, personSignedWaivers: [lapsed] })).toBe(true);
  });

  it("is true for a release signed on another booking that aged out", () => {
    expect(resolve({ personSignedWaivers: [lapsed] })).toBe(true);
  });

  it("is true for a release signed against terms the shop has since changed", () => {
    expect(resolve({ personSignedWaivers: [completedWaiver()], currentTemplateVersion: 2 })).toBe(
      true,
    );
  });

  it("is true for a cleared referral whose physician's evaluation is over a year old", () => {
    const cleared = completedWaiver({
      status: "medical_review",
      medicalClearedAt: SIGN_NOW,
      medicalClearanceEvaluatedOn: "2025-01-02",
    });
    expect(resolve({ personSignedWaivers: [cleared] })).toBe(true);
  });

  it("is false while a current release covers the seat", () => {
    expect(resolve({ personSignedWaivers: [lapsed, completedWaiver({ id: "record-2" })] })).toBe(
      false,
    );
  });

  it("is false once a fresh link is out: the seat reads as awaiting that signature", () => {
    const fresh = completedWaiver({
      id: "record-2",
      status: "pending",
      signedAt: null,
      completedAt: null,
    });
    expect(resolve({ bookingWaiver: fresh, personSignedWaivers: [lapsed] })).toBe(false);
  });

  it("is false under an open medical hold, which outranks it", () => {
    const hold = completedWaiver({ id: "record-2", status: "medical_review" });
    expect(resolve({ personSignedWaivers: [lapsed, hold] })).toBe(false);
  });

  it("counts a signature a fresh link on another seat superseded (D2)", () => {
    // The evidence carries a superseded clean signature only from the
    // signer's own seat (`listSignedWaiversByPerson`); it still lapsed.
    expect(resolve({ personSignedWaivers: [{ ...lapsed, supersededAt: SIGN_NOW }] })).toBe(true);
  });

  it("reads a rider's lapsed release the same way, held record or not", () => {
    const parked = completedWaiver({
      status: "medical_review",
      signedAt: lapsedAt,
      completedAt: lapsedAt,
    });
    expect(resolve({ personSignedWaivers: [parked], heldToMedical: false })).toBe(true);
    expect(resolve({ personSignedWaivers: [completedWaiver()], heldToMedical: false })).toBe(false);
  });
});

/**
 * The diver record answers "has this person signed?" — a fact about the person
 * and the shop, not about any one booking. Before this, that question could
 * only be answered from inside a booking, so a diver with no booking yet had
 * no answer at all.
 */
describe("shop-level waiver standing", () => {
  const status = (records: WaiverRecord[], version: number | null = 1) =>
    shopWaiverStanding({
      personSignedWaivers: records,
      currentTemplateVersion: version,
      now: SIGN_NOW,
    });

  it("reads as never signed with no evidence at all", () => {
    expect(status([])).toEqual({ state: "none" });
  });

  it("reads a clean, current signature as good, with the date it runs out", () => {
    const signedAt = new Date(SIGN_NOW.getTime() - 60_000);
    const result = status([completedWaiver({ signedAt, completedAt: signedAt })]);
    expect(result.state).toBe("signed");
    if (result.state !== "signed") throw new Error("unreachable");
    expect(result.signedAt).toEqual(signedAt);
    expect(result.expiresAt.getTime()).toBe(signedAt.getTime() + WAIVER_SIGNATURE_VALIDITY_MS);
  });

  it("tells 'signed here before, needs signing again' apart from 'never signed'", () => {
    // Two ways a signature stops standing, and both are the same conversation
    // at the desk: sign again.
    const aged = completedWaiver({
      signedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1),
    });
    expect(status([aged])).toEqual({ state: "lapsed", signedAt: aged.signedAt });

    // A shop edit bumps the template: those are terms this diver never agreed to.
    const oldTerms = completedWaiver();
    expect(status([oldTerms], 2)).toEqual({ state: "lapsed", signedAt: oldTerms.signedAt });
  });

  it("carries the newest signature when several are on file", () => {
    const older = completedWaiver({
      id: "older",
      signedAt: new Date(SIGN_NOW.getTime() - 200_000),
      completedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    const newer = completedWaiver({ id: "newer" });
    const result = status([older, newer]);
    expect(result.state).toBe("signed");
    if (result.state !== "signed") throw new Error("unreachable");
    expect(result.signedAt).toEqual(newer.signedAt);
  });

  it("fails closed to a medical hold made at or after the last clean signature", () => {
    const signed = completedWaiver({ id: "signed" });
    const hold = completedWaiver({
      id: "hold",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 30_000),
      completedAt: new Date(SIGN_NOW.getTime() - 30_000),
    });
    const result = status([signed, hold]);
    expect(result.state).toBe("medical_review");
  });

  it("lets a clean signature made *after* a resolved-looking hold stand", () => {
    // The hold is older than the signature, so the diver disclosed, was seen,
    // and signed afterwards. The signature is the later word.
    const hold = completedWaiver({
      id: "hold",
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - 500_000),
      completedAt: new Date(SIGN_NOW.getTime() - 500_000),
    });
    const signed = completedWaiver({ id: "signed" });
    expect(status([hold, signed]).state).toBe("signed");
  });

  it("keeps a superseded referral no physician cleared as a hold (glossary: Medical hold)", () => {
    // Superseding moves the hold off its seat so the seat can take a fresh
    // link; only a clearance or a later clean release ends it.
    const hold = completedWaiver({
      id: "hold",
      status: "medical_review",
      supersededAt: SIGN_NOW,
    });
    expect(status([hold]).state).toBe("medical_review");
    const cleared = completedWaiver({
      id: "cleared",
      status: "medical_review",
      supersededAt: SIGN_NOW,
      medicalClearedAt: SIGN_NOW,
    });
    expect(status([cleared]).state).not.toBe("medical_review");
  });

  it("tells a refused evaluation apart from one nobody has answered", () => {
    // The whole point at the level the diver record reads: same block,
    // different sentence, and the refused letter reachable rather than stored
    // with no door back to it.
    const declinedAt = new Date(SIGN_NOW.getTime() + 60_000);
    const refused = completedWaiver({
      id: "refused",
      status: "medical_review",
      medicalClearanceDeclinedAt: declinedAt,
      medicalClearanceDeclinedByPersonId: "staff-1",
      medicalClearanceEvaluatedOn: "2026-07-18",
      medicalClearanceDocumentUrl: "https://media.example.com/medical-clearances/refused.pdf",
    });
    expect(status([refused])).toMatchObject({
      state: "medical_not_cleared",
      declinedAt,
      evaluatedOn: "2026-07-18",
      evaluation: { recordId: "refused", documentOnFile: true },
    });
    // And the gate is unmoved: a refusal is still an unresolved hold, still not
    // a clean completion, and still never a current release.
    expect(isUnresolvedMedicalHold(refused)).toBe(true);
    expect(isCleanCompletion(refused)).toBe(false);
    expect(isCompletedWaiverCurrent(refused, 1, SIGN_NOW)).toBe(false);
    expect(waiverStanding(refused)).toBe("medical_not_cleared");
  });

  it("keeps a refusal out of the mark a manifest reads", () => {
    // `medicalWaiverMark` is what prints "cleared by a physician" at the rail.
    // A refusal must never reach it: the crew's line about this diver comes
    // from the blocker, which says the opposite thing.
    const refused = completedWaiver({
      id: "refused",
      status: "medical_review",
      medicalClearanceDeclinedAt: SIGN_NOW,
      medicalClearanceDeclinedByPersonId: "staff-1",
      medicalClearanceEvaluatedOn: "2026-07-18",
      medicalClearancePhysicianName: "Dr. Imani Reyes",
    });
    expect(medicalWaiverMark(refused)).toBeNull();
  });
});

/**
 * **A minor's release is signed twice** (ADR 20260907-guardian-co-signature) —
 * the standing half of it. `shopWaiverStanding` is what the diver's own record
 * and the carried-preparation reader both call, so a solo minor signature has
 * to read as its own state there rather than as "Signed"; and the mark that
 * travels to the manifest has to carry who co-signed.
 */
describe("a minor's co-signature", () => {
  const guardianSignedAt = new Date(SIGN_NOW.getTime() - 60_000);
  /** Twelve on the day the release was signed, in the shop's own zone. */
  const minor = { dateOfBirth: "2014-01-01", minorDeclared: false, timezone: "America/New_York" };
  const soloRecord = () => completedWaiver({ guardianSignedAt: null });
  const coSignedRecord = () =>
    completedWaiver({
      guardianSignedAt,
      guardianName: "Jonas Fischer",
      guardianRelationship: "parent",
      medicalAnswers: { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} },
    });
  const standing = (records: WaiverRecord[], signer?: GuardianSigner) =>
    shopWaiverStanding({
      personSignedWaivers: records,
      currentTemplateVersion: 1,
      signer,
      now: SIGN_NOW,
    });

  it("does not read a minor's solo signature as Signed", () => {
    const record = soloRecord();
    expect(standing([record], minor)).toEqual({
      state: "guardian_missing",
      signedAt: record.signedAt,
    });
  });

  it("reads it as Signed once the guardian has co-signed", () => {
    expect(standing([coSignedRecord()], minor).state).toBe("signed");
  });

  it("answers as before for an adult and for a caller that names no signer", () => {
    expect(standing([soloRecord()], { ...minor, dateOfBirth: "1990-01-01" }).state).toBe("signed");
    expect(standing([soloRecord()]).state).toBe("signed");
  });

  it("puts the co-signer on the mark the manifest reads, and nothing when nobody co-signed", () => {
    expect(medicalWaiverMark(coSignedRecord())?.guardian).toEqual({
      name: "Jonas Fischer",
      relationship: "parent",
    });
    expect(
      medicalWaiverMark(
        completedWaiver({
          medicalAnswers: { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} },
          guardianSignedAt: null,
        }),
      )?.guardian,
    ).toBeNull();
  });
});

/**
 * **The release a rider's seat stands on** (H-20261009-rider-snorkeler-medical). A rider is
 * held to the shop's release and to nothing in the medical, so a signature a
 * referral parked or a physician refused is still a signature, and an older
 * clean one is not outranked by a later hold. Everything else about the
 * signature still applies: current terms, inside the year, not superseded.
 */
describe("effectiveReleaseForRiderSeat", () => {
  const args = (over: Partial<Parameters<typeof effectiveReleaseForRiderSeat>[0]>) => ({
    bookingWaiver: null,
    personSignedWaivers: [],
    currentTemplateVersion: 1,
    now: SIGN_NOW,
    ...over,
  });

  it("stands on a signature a referral or a refusal held", () => {
    const held = completedWaiver({ status: "medical_review" });
    expect(effectiveReleaseForRiderSeat(args({ personSignedWaivers: [held] }))).toBe(held);
    const refused = completedWaiver({
      status: "medical_review",
      medicalClearanceDeclinedAt: SIGN_NOW,
    });
    expect(effectiveReleaseForRiderSeat(args({ bookingWaiver: refused }))).toBe(refused);
  });

  it("takes the newest signature, held or clean", () => {
    const olderClean = completedWaiver({
      id: "clean",
      signedAt: new Date(SIGN_NOW.getTime() - 200_000),
    });
    const newerHold = completedWaiver({ id: "hold", status: "medical_review" });
    expect(
      effectiveReleaseForRiderSeat(args({ personSignedWaivers: [olderClean, newerHold] }))?.id,
    ).toBe("hold");
  });

  it("refuses a held signature past the year, or against terms the shop has since changed", () => {
    const aged = completedWaiver({
      status: "medical_review",
      signedAt: new Date(SIGN_NOW.getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 1),
    });
    expect(effectiveReleaseForRiderSeat(args({ personSignedWaivers: [aged] }))).toBeNull();
    expect(effectiveReleaseForRiderSeat(args({ bookingWaiver: aged }))).toBeNull();
    const oldTerms = completedWaiver({
      status: "medical_review",
      templateVersion: 0,
      templateGeneration: 0,
    });
    expect(effectiveReleaseForRiderSeat(args({ personSignedWaivers: [oldTerms] }))).toBeNull();
  });

  it("refuses a superseded signature, a retired refusal included", () => {
    const retired = completedWaiver({
      status: "medical_review",
      medicalClearanceDeclinedAt: SIGN_NOW,
      supersededAt: SIGN_NOW,
    });
    expect(effectiveReleaseForRiderSeat(args({ personSignedWaivers: [retired] }))).toBeNull();
  });

  it("refuses a held record with no signature time on it", () => {
    const unsigned = completedWaiver({
      status: "medical_review",
      signedAt: null,
      completedAt: null,
    });
    expect(effectiveReleaseForRiderSeat(args({ bookingWaiver: unsigned }))).toBeNull();
  });

  it("hands back the seat's own unsigned link when nothing is signed, for the send flow", () => {
    const pending = completedWaiver({ status: "pending", signedAt: null, completedAt: null });
    expect(effectiveReleaseForRiderSeat(args({ bookingWaiver: pending }))).toBe(pending);
  });

  it("hands back an unsigned release too, so the desk reads it as for a diver's seat", () => {
    const lapsed = completedWaiver({
      status: "pending",
      signedAt: null,
      completedAt: null,
    });
    const rider = effectiveReleaseForRiderSeat(args({ bookingWaiver: lapsed }));
    expect(rider).toBe(lapsed);
    expect(rider).toBe(effectiveWaiverForBooking(args({ bookingWaiver: lapsed })));
    expect(waiverStanding(rider)).toBe("awaiting_signature");
  });
});

describe("isSampleRelease", () => {
  it("is true while the live release is DiveDay's starting text, or there is none", () => {
    expect(isSampleRelease(DEFAULT_WAIVER_BODY)).toBe(true);
    expect(isSampleRelease(null)).toBe(true);
    expect(isSampleRelease(undefined)).toBe(true);
  });

  it("is false once the shop has published any words of its own", () => {
    expect(isSampleRelease(`${DEFAULT_WAIVER_BODY}\n\nBlue Mantis Diving, Key Largo.`)).toBe(false);
    // Byte-equal, not near-equal: one changed character is the shop's edit.
    expect(isSampleRelease(DEFAULT_WAIVER_BODY.replace("crew", "Crew"))).toBe(false);
  });
});
