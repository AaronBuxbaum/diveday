import { describe, expect, it } from "vitest";
import type { Certification, WaiverRecord } from "@/db/schema";
import { aTripRequirement } from "@/test/trip-requirement";
import { calculateReadiness } from "./readiness/calculate";

const waiver = {
  status: "completed",
} as WaiverRecord;
const openWater = { status: "verified", level: "open_water" } as Certification;
const tripRequirement = aTripRequirement({
  requiresWaiver: true,
  minimumCertificationLevel: "advanced_open_water",
  requiredSpecialties: ["deep"],
  requiresNitrox: true,
});
const advancedCourse = {
  minimumLevel: "open_water" as const,
  certifiesLevel: "advanced_open_water" as const,
  intro: false,
};

describe("the boundaries of course-site lowering", () => {
  it("never lowers the trip's own level, Deep, or nitrox requirements", () => {
    const result = calculateReadiness({
      participantType: "diver",
      timezone: "UTC",
      now: new Date("2026-07-18T12:00:00.000Z"),
      requirement: tripRequirement,
      siteRequirement: {
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: ["deep", "wreck"],
        requiresNitrox: false,
      },
      waiver,
      certifications: [openWater],
      specialtyCertifications: [],
      nitroxCertifications: [],
      trainingDive: advancedCourse,
    });
    expect(result.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "certification_insufficient" }),
        expect.objectContaining({ code: "specialty_missing", params: { specialty: "deep" } }),
        expect.objectContaining({ code: "specialty_missing", params: { specialty: "wreck" } }),
        expect.objectContaining({ code: "nitrox_missing" }),
      ]),
    );
  });
});
