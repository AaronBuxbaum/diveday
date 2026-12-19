import { describe, expect, it } from "vitest";
import type { WaiverRecord } from "@/db/schema";
import { aTripRequirement } from "@/test/trip-requirement";
import { calculateReadiness } from "./readiness";
import {
  certification,
  diverReadiness,
  now,
  requirement,
  signedWaiver,
} from "./readiness.test-support";

/**
 * The boarding gate's half of the physician-clearance change.
 * `src/lib/waivers/waivers.test.ts` pins the resolution rules; this pins the only thing
 * that matters at the rail — whether the diver may board.
 */
describe("physician clearance and the medical block", () => {
  const heldNow = new Date("2026-07-24T12:00:00.000Z");

  it("still blocks a referral nobody has cleared", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: { ...signedWaiver, status: "medical_review" } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.blockers).toContainEqual({ code: "medical_review" });
  });

  it("clears the block once a physician clearance is recorded", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: {
        ...signedWaiver,
        status: "medical_review",
        medicalClearedAt: new Date("2026-07-24T09:00:00.000Z"),
        medicalClearedByPersonId: "staff-1",
      } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.blockers).not.toContainEqual({ code: "medical_review" });
  });

  it("fails closed on a half-written clearance — a date with nobody behind it is not a clearance", () => {
    // The database refuses this pair outright
    // (`waiver_records_medical_clearance_attributed`); the domain must not
    // depend on that being the only thing standing between a diver and the
    // boat, so the *absence of a date* is what the gate reads and a stray
    // person id alone lifts nothing.
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: {
        ...signedWaiver,
        status: "medical_review",
        medicalClearedAt: null,
        medicalClearedByPersonId: "staff-1",
      } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.blockers).toContainEqual({ code: "medical_review" });
  });
});

/**
 * A medical answer is a fact about the diver, not about the trip
 * (H-20261006-medical-holds-every-departure): a departure that does not require the release still
 * holds a
 * diver whose questionnaire referred them to a physician, or whose physician
 * said no. Only the release's own blockers follow the departure's setting.
 */
describe("the medical block on a departure that does not require the waiver", () => {
  const heldNow = new Date("2026-07-24T12:00:00.000Z");
  const noWaiverRequirement = aTripRequirement({
    ...requirement,
    requiresWaiver: false,
  });
  const refusedAt = new Date("2026-07-23T09:00:00.000Z");

  it.each([
    ["an open referral", { status: "medical_review" }, "medical_review"],
    [
      "a physician's refusal",
      { status: "medical_review", medicalClearanceDeclinedAt: refusedAt },
      "medical_not_cleared",
    ],
  ] as const)("holds %s", (_label, overrides, code) => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement: noWaiverRequirement,
      waiver: { ...signedWaiver, ...overrides } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers).toEqual([{ code }]);
  });

  // Raised ahead of the requirements, like identity_unconfirmed: a departure
  // nobody has configured yet still holds a diver a physician has to see
  it.each([
    ["an open referral", { status: "medical_review" }, "medical_review"],
    [
      "a physician's refusal",
      { status: "medical_review", medicalClearanceDeclinedAt: refusedAt },
      "medical_not_cleared",
    ],
  ] as const)("names %s on a departure with no requirements set", (_label, overrides, code) => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement: null,
      waiver: { ...signedWaiver, ...overrides } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers).toEqual([{ code }, { code: "requirements_not_configured" }]);
  });

  it("boards a cleared referral", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement: noWaiverRequirement,
      waiver: {
        ...signedWaiver,
        status: "medical_review",
        medicalClearedAt: refusedAt,
        medicalClearedByPersonId: "staff-1",
      } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.status).toBe("ready");
  });

  it("fails closed on a half-written clearance there too", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement: noWaiverRequirement,
      waiver: {
        ...signedWaiver,
        status: "medical_review",
        medicalClearedAt: null,
        medicalClearedByPersonId: "staff-1",
      } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.blockers).toContainEqual({ code: "medical_review" });
  });

  it.each([
    ["no release at all", null],
    ["an unsigned release", { status: "pending" }],
  ] as const)("still asks nothing of the release itself with %s", (_label, waiver) => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement: noWaiverRequirement,
      waiver: waiver as WaiverRecord | null,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.status).toBe("ready");
  });

  it("boards a clean release signed after the refusal (H-20261007-after-physician-says-no)", () => {
    // `effectiveWaiverForBooking` hands the engine the newer clean record; the
    // refusal it stands over is a warning on the surfaces, not a blocker.
    const result = diverReadiness({
      timezone: "UTC",
      requirement: noWaiverRequirement,
      waiver: signedWaiver,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.status).toBe("ready");
  });

  it("raises the medical code once on a departure that does require the waiver", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: {
        ...signedWaiver,
        status: "medical_review",
        medicalClearanceDeclinedAt: refusedAt,
      } as WaiverRecord,
      certifications: [certification()],
      now: heldNow,
    });
    expect(result.blockers).toEqual([{ code: "medical_not_cleared" }]);
  });
});

/**
 * **A rider is never held on a medical** (H-20261009-rider-snorkeler-medical): someone who
 * stays on the boat is not blocked by a referral or a physician's "no", while
 * a snorkeler keeps the dive medical exactly as a diver does. The rider still
 * signs the release, and a held record is a signed one.
 */
describe("calculateReadiness — the medical by participant type (H-20261009-rider-snorkeler-medical)", () => {
  const refusedAt = new Date("2026-07-17T09:00:00.000Z");
  const holds = [
    ["an open referral", { status: "medical_review" }, "medical_review"],
    [
      "a physician's refusal",
      { status: "medical_review", medicalClearanceDeclinedAt: refusedAt },
      "medical_not_cleared",
    ],
  ] as const;

  it.each(holds)("boards a rider over %s, as a signed release", (_label, overrides) => {
    const result = calculateReadiness({
      timezone: "UTC",
      requirement,
      waiver: { ...signedWaiver, ...overrides } as WaiverRecord,
      certifications: [],
      participantType: "rider",
      now,
    });
    expect(result).toEqual({ status: "ready", blockers: [] });
  });

  it.each(holds)(
    "names no medical code for a rider over %s on an unconfigured departure",
    (_label, overrides) => {
      const result = calculateReadiness({
        timezone: "UTC",
        requirement: null,
        waiver: { ...signedWaiver, ...overrides } as WaiverRecord,
        certifications: [],
        participantType: "rider",
        now,
      });
      expect(result.blockers).toEqual([{ code: "requirements_not_configured" }]);
    },
  );

  it.each(holds)("still holds a snorkeler over %s", (_label, overrides, code) => {
    const result = calculateReadiness({
      timezone: "UTC",
      requirement,
      waiver: { ...signedWaiver, ...overrides } as WaiverRecord,
      certifications: [],
      participantType: "snorkeler",
      now,
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers).toEqual([{ code }]);
  });

  it.each(holds)("still holds a seat with no type over %s", (_label, overrides, code) => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: { ...signedWaiver, ...overrides } as WaiverRecord,
      certifications: [certification()],
      now,
    });
    expect(result.blockers).toEqual([{ code }]);
  });

  it.each([
    ["no release", null, "waiver_not_sent"],
    ["an unsigned release", { status: "pending" }, "waiver_pending"],
  ] as const)("still asks a rider for the release with %s", (_label, waiver, code) => {
    const result = calculateReadiness({
      timezone: "UTC",
      requirement,
      waiver: waiver as WaiverRecord | null,
      certifications: [],
      participantType: "rider",
      now,
    });
    expect(result.blockers).toEqual([{ code }]);
  });

  it("still asks for a guardian on a minor rider's solo signature that a referral held", () => {
    const result = calculateReadiness({
      requirement,
      waiver: {
        ...signedWaiver,
        status: "medical_review",
        signedAt: new Date("2026-07-10T12:00:00.000Z"),
        completedAt: new Date("2026-07-10T12:00:00.000Z"),
        guardianSignedAt: null,
      } as WaiverRecord,
      certifications: [],
      participantType: "rider",
      dateOfBirth: "2012-03-04",
      timezone: "America/New_York",
      now,
    });
    expect(result.blockers).toEqual([{ code: "guardian_signature_missing" }]);
  });
});
