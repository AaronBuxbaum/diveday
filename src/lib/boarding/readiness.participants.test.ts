import { describe, expect, it } from "vitest";
import type { WaiverRecord } from "@/db/schema";
import { aWaiverRecord } from "@/test/waiver-record";
import { calculateReadiness, READINESS_BLOCKERS } from "./readiness";
import {
  certification,
  deepRequirement,
  nitroxRequirement,
  now,
  paymentRequirement,
  requirement,
  signedWaiver,
} from "./readiness.test-support";

/**
 * **A minor's release is signed twice** (ADR 20260907-guardian-co-signature).
 * The engine's own arm of it: everything about *whether* a guardian was needed
 * is `src/lib/people/guardian.ts`'s and tested there, so what is pinned here is the
 * one thing only the engine decides — that a solo minor signature raises
 * exactly one blocker, in the waiver category, and never doubles up with the
 * line an unsigned or expired release already carries.
 */
describe("calculateReadiness — the guardian co-signature", () => {
  /** Signed 2026-07-18 at 23:30 New York, which is the 19th in UTC. */
  const signedAt = new Date("2026-07-19T03:30:00.000Z");
  const minorsSoloWaiver = aWaiverRecord({
    signedAt,
    completedAt: signedAt,
    guardianSignedAt: null,
  });
  const base = {
    participantType: "diver" as const,
    requirement,
    certifications: [certification()],
    timezone: "America/New_York",
    now,
  };

  it("blocks a diver who was a minor on the day they signed alone", () => {
    const result = calculateReadiness({
      ...base,
      waiver: minorsSoloWaiver,
      dateOfBirth: "2012-03-04",
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers.map((blocker) => blocker.code)).toEqual(["guardian_signature_missing"]);
    expect(READINESS_BLOCKERS.guardian_signature_missing.category).toBe("waiver");
  });

  it("clears the same diver once a guardian has co-signed", () => {
    expect(
      calculateReadiness({
        ...base,
        waiver: aWaiverRecord({ ...minorsSoloWaiver, guardianSignedAt: signedAt }),
        dateOfBirth: "2012-03-04",
      }).status,
    ).toBe("ready");
  });

  it("never raises it for an adult, or for a diver with no date of birth on file", () => {
    for (const dateOfBirth of ["1990-03-04", null, undefined]) {
      expect(calculateReadiness({ ...base, waiver: minorsSoloWaiver, dateOfBirth }).status).toBe(
        "ready",
      );
    }
  });

  it("raises it for a seat its booker marked Under 18 when no date is on file", () => {
    expect(
      calculateReadiness({ ...base, waiver: minorsSoloWaiver, minorDeclared: true }).blockers.map(
        (blocker) => blocker.code,
      ),
    ).toEqual(["guardian_signature_missing"]);
    // A date on file decides: a staffer corrects a wrong tick by entering it.
    expect(
      calculateReadiness({
        ...base,
        waiver: minorsSoloWaiver,
        minorDeclared: true,
        dateOfBirth: "1990-03-04",
      }).status,
    ).toBe("ready");
  });

  it("measures the signing day in the shop's zone, not the server's", () => {
    // Eighteen on 2026-07-19. In New York the signature landed on the 18th, so
    // they were still a minor; read in UTC the same instant is the 19th.
    const turnsEighteenOnThe19th = { ...base, waiver: minorsSoloWaiver, dateOfBirth: "2008-07-19" };
    expect(calculateReadiness(turnsEighteenOnThe19th).status).toBe("blocked");
    expect(calculateReadiness({ ...turnsEighteenOnThe19th, timezone: "UTC" }).status).toBe("ready");
  });

  /**
   * `timezone` is required on `ReadinessInput`: it once defaulted to UTC, and
   * a caller that left it off cleared this diver. A compile error now stands
   * where that default was.
   */
  it("blocks a solo signature at 23:30 Honolulu on the eve of the 18th birthday", () => {
    const lateEve = new Date("2026-07-19T09:30:00.000Z");
    const input = {
      ...base,
      waiver: aWaiverRecord({ ...minorsSoloWaiver, signedAt: lateEve, completedAt: lateEve }),
      dateOfBirth: "2008-07-19",
    };
    const result = calculateReadiness({ ...input, timezone: "Pacific/Honolulu" });
    expect(result.status).toBe("blocked");
    expect(result.blockers.map((blocker) => blocker.code)).toEqual(["guardian_signature_missing"]);
    expect(calculateReadiness({ ...input, timezone: "UTC" }).status).toBe("ready");
  });

  it("stays silent where the release itself is the blocker, so the crew reads one line", () => {
    const minor = { dateOfBirth: "2012-03-04" };
    const cases: Array<[WaiverRecord | null, string]> = [
      [null, "waiver_not_sent"],
      [aWaiverRecord({ ...minorsSoloWaiver, status: "pending" }), "waiver_pending"],
      [
        aWaiverRecord({
          ...minorsSoloWaiver,
          status: "medical_review",
          medicalReviewRequired: true,
        }),
        "medical_review",
      ],
    ];
    for (const [waiver, expected] of cases) {
      const codes = calculateReadiness({ ...base, ...minor, waiver }).blockers.map((b) => b.code);
      expect(codes).toEqual([expected]);
    }
  });
});

describe("calculateReadiness — participant types (ADR 20261007-participant-types)", () => {
  it("asks a rider or a snorkeler for no card, but still for the waiver", () => {
    for (const participantType of ["rider", "snorkeler"] as const) {
      const unsigned = calculateReadiness({
        timezone: "UTC",
        requirement: nitroxRequirement,
        waiver: null,
        certifications: [],
        participantType,
        now,
      });
      const codes = unsigned.blockers.map((blocker) => blocker.code);
      expect(codes).toContain("waiver_not_sent");
      expect(codes.filter((code) => /^(certification|nitrox|specialty)_/.test(code))).toEqual([]);

      expect(
        calculateReadiness({
          timezone: "UTC",
          requirement: deepRequirement,
          waiver: signedWaiver,
          certifications: [],
          participantType,
          now,
        }).status,
      ).toBe("ready");
    }
  });

  it("still asks a diver for the card", () => {
    expect(
      calculateReadiness({
        timezone: "UTC",
        requirement,
        waiver: signedWaiver,
        certifications: [],
        participantType: "diver",
        now,
      }).blockers.map((blocker) => blocker.code),
    ).toContain("certification_missing");
  });

  it("clears the payment gate for a non-diver seat the shop priced at nothing, and only that", () => {
    const base = { requirement: paymentRequirement, waiver: signedWaiver, now };
    const free = calculateReadiness({
      timezone: "UTC",
      ...base,
      certifications: [],
      participantType: "rider",
      statedFree: true,
    });
    expect(free.status).toBe("ready");
    const unpriced = calculateReadiness({
      timezone: "UTC",
      ...base,
      certifications: [],
      participantType: "rider",
    });
    expect(unpriced.status).toBe("blocked");
    // A diver is never waved through on a stated-free flag.
    const diverSeat = calculateReadiness({
      timezone: "UTC",
      ...base,
      certifications: [certification()],
      participantType: "diver",
      statedFree: true,
    });
    expect(diverSeat.status).toBe("blocked");
  });
});
