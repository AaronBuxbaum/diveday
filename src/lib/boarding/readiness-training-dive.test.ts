import { describe, expect, it } from "vitest";
import type { Certification } from "@/db/schema";
import type { TrainingDiveCourse } from "@/lib/training/training-mark";
import { aCertification } from "@/test/cards";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import { calculateReadiness } from "./readiness/calculate";

/** A marked training dive's level; the rest of readiness is in `readiness.test.ts`. */
const now = new Date("2026-07-18T12:00:00.000Z");
const requirement = aTripRequirement({
  requiresWaiver: true,
  minimumCertificationLevel: null,
  requiredSpecialties: [],
});
const deepRequirement = aTripRequirement({
  ...requirement,
  requiredSpecialties: ["deep"],
});
const signedWaiver = aWaiverRecord({
  status: "completed",
});

function certification(overrides: Partial<Certification> = {}): Certification {
  return aCertification({ status: "verified", level: "advanced_open_water", ...overrides });
}

const aow: TrainingDiveCourse = {
  minimumLevel: "open_water",
  certifiesLevel: "advanced_open_water",
  intro: false,
};

describe("calculateReadiness — a marked training dive's level (issue #2731)", () => {
  const openWaterCard = [certification({ level: "open_water" })];
  const base = {
    participantType: "diver" as const,
    requirement,
    siteRequirement: {
      minimumCertificationLevel: "advanced_open_water" as const,
      requiredSpecialties: [],
      requiresNitrox: false,
    },
    waiver: signedWaiver,
    certifications: openWaterCard,
    timezone: "America/New_York",
    now,
  };
  const codes = (input: Parameters<typeof calculateReadiness>[0]) =>
    calculateReadiness(input).blockers.map((blocker) => blocker.code);

  it("holds the diver to the site level without one", () => {
    expect(codes(base)).toContain("certification_insufficient");
  });

  it("takes the course's own minimum in place of a level it certifies", () => {
    expect(codes({ ...base, trainingDive: aow })).toEqual([]);
  });

  it("never lowers a site's level above what the course certifies", () => {
    expect(
      codes({
        ...base,
        siteRequirement: {
          minimumCertificationLevel: "rescue",
          requiredSpecialties: [],
          requiresNitrox: false,
        },
        trainingDive: aow,
      }),
    ).toEqual(["certification_insufficient"]);
  });

  it("never removes the gate: an intro session or a course certifying nothing lowers nothing", () => {
    const dsd: TrainingDiveCourse = { minimumLevel: null, certifiesLevel: null, intro: true };
    expect(codes({ ...base, trainingDive: dsd })).toContain("certification_insufficient");
    expect(codes({ ...base, certifications: [], trainingDive: dsd })).toContain(
      "certification_missing",
    );
    expect(codes({ ...base, trainingDive: { ...aow, certifiesLevel: null } })).toContain(
      "certification_insufficient",
    );
  });

  it("still asks the course's minimum on a sighted card", () => {
    expect(
      codes({
        ...base,
        certifications: [certification({ level: "open_water", status: "pending" })],
        trainingDive: aow,
      }),
    ).toEqual(["certification_pending"]);
  });

  it("leaves a specialty and nitrox gate standing", () => {
    expect(
      codes({
        ...base,
        requirement: aTripRequirement({ ...deepRequirement, requiresNitrox: true }),
        trainingDive: aow,
      }),
    ).toEqual(["specialty_missing", "nitrox_missing"]);
  });
});
