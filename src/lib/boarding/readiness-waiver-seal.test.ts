import { describe, expect, it } from "vitest";
import { aCertification } from "@/test/cards";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import { aboardBlockerKind } from "./readiness/blockers";
import { calculateReadiness } from "./readiness/calculate";
import { READINESS_BLOCKERS } from "./readiness-blocker-codes";

/**
 * **A release whose seal failed is not a release the boat can lean on**.
 * The nightly seal check writes `integrity_valid = false` when
 * a signed release no longer matches its seal: a medical "yes" turned to "no"
 * in the database after signing still reads as a clean completion, so the
 * status alone would board the diver. The verdict holds them instead, and the
 * crew stops and investigates.
 */
const now = new Date("2026-07-18T12:00:00.000Z");
const requirement = aTripRequirement({
  requiresWaiver: true,
  minimumCertificationLevel: "open_water",
  requiredSpecialties: [],
});
const noWaiverRequirement = aTripRequirement({ ...requirement, requiresWaiver: false });
const card = aCertification({ level: "advanced_open_water", status: "verified" });
const signed = aWaiverRecord({
  status: "completed",
  integrityValid: true,
  integrityCheckedAt: new Date("2026-07-18T03:00:00.000Z"),
});
const tampered = aWaiverRecord({ ...signed, integrityValid: false });
const unsealed = aWaiverRecord({ ...signed, integrityValid: null, integrityCheckedAt: null });

function codesFor(input: Partial<Parameters<typeof calculateReadiness>[0]>) {
  const result = calculateReadiness({
    participantType: "diver",
    timezone: "UTC",
    requirement,
    waiver: signed,
    certifications: [card],
    now,
    ...input,
  });
  return { status: result.status, codes: result.blockers.map((blocker) => blocker.code) };
}

describe("a signed release whose seal failed", () => {
  it("is ready while the seal holds", () => {
    expect(codesFor({ waiver: signed })).toEqual({ status: "ready", codes: [] });
  });

  it("is unchanged for a release that was never sealed", () => {
    expect(codesFor({ waiver: unsealed })).toEqual({ status: "ready", codes: [] });
  });

  it("holds a diver whose release changed after signing", () => {
    expect(codesFor({ waiver: tampered })).toEqual({
      status: "blocked",
      codes: ["waiver_seal_failed"],
    });
  });

  it("says it once, never as a release that was not sent", () => {
    const { codes } = codesFor({ waiver: tampered });
    expect(codes).not.toContain("waiver_not_sent");
    expect(codes).not.toContain("waiver_pending");
  });

  // The seal covers the medical answers, and a medical answer holds the diver
  // on every departure (H-20261006-medical-holds-every-departure): a release
  // edited from "yes" to "no" is the same doubt on a trip that asks no waiver.
  it("holds on a departure that does not ask for the waiver", () => {
    expect(codesFor({ requirement: noWaiverRequirement, waiver: tampered })).toEqual({
      status: "blocked",
      codes: ["waiver_seal_failed"],
    });
  });

  it("holds on a departure nobody has configured yet", () => {
    expect(codesFor({ requirement: null, waiver: tampered }).codes).toEqual([
      "waiver_seal_failed",
      "requirements_not_configured",
    ]);
  });

  it("holds a rider and a snorkeler as well as a diver", () => {
    for (const participantType of ["rider", "snorkeler", "diver"] as const) {
      expect(codesFor({ waiver: tampered, participantType }).codes).toContain("waiver_seal_failed");
    }
  });

  it("keeps a referral's hold beside it: both are true", () => {
    const heldAndTampered = aWaiverRecord({
      ...tampered,
      status: "medical_review",
      medicalReviewRequired: true,
    });
    expect(codesFor({ waiver: heldAndTampered }).codes).toEqual([
      "medical_review",
      "waiver_seal_failed",
    ]);
  });

  it("is not read as a clean release because its status still says completed", () => {
    expect(tampered.status).toBe("completed");
    expect(codesFor({ waiver: tampered }).status).toBe("blocked");
  });

  it("reads as a waiver problem, and an unknown one for who is aboard", () => {
    expect(READINESS_BLOCKERS.waiver_seal_failed.category).toBe("waiver");
    expect(aboardBlockerKind([{ code: "waiver_seal_failed" }])).toBe(
      aboardBlockerKind([{ code: "waiver_not_sent" }]),
    );
  });
});
