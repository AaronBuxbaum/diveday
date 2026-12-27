import { describe, expect, it } from "vitest";
import { calculateReadiness } from "@/lib/boarding/readiness";
import type { RequiredCourseForm } from "@/lib/training/course-forms";
import { aTripRequirement } from "@/test/trip-requirement";

const SHOP = "00000000-0000-4000-8000-000000000001";
const BOOKING = "00000000-0000-4000-8000-0000000000b1";
const PERSON = "00000000-0000-4000-8000-0000000000a1";
const now = new Date("2026-10-08T15:00:00.000Z");

const release: RequiredCourseForm = {
  shopId: SHOP,
  formId: "form-release",
  versionId: "release-v1",
  version: 1,
  title: "Liability release",
  position: 0,
};

const student = {
  requirement: aTripRequirement({
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
  }),
  waiver: null,
  certifications: [],
  now,
  timezone: "America/New_York",
  participantType: "diver" as const,
};

const courseForms = {
  shopId: SHOP,
  bookingId: BOOKING,
  personId: PERSON,
  required: [release],
  timezone: "America/New_York",
};

describe("a course student's forms at boarding", () => {
  it("blocks on an ordinary form nobody signed", () => {
    expect(
      calculateReadiness({
        ...student,
        dateOfBirth: "1990-01-01",
        courseForms: { ...courseForms, signatures: [] },
      }).blockers,
    ).toEqual([{ code: "course_form_unsigned", params: { formTitle: release.title } }]);
  });

  it("asks for the guardian when a minor signed alone", () => {
    const signature = {
      shopId: SHOP,
      bookingId: BOOKING,
      personId: PERSON,
      formVersionId: release.versionId,
      signedAt: now,
      guardianSignedAt: null,
    };
    expect(
      calculateReadiness({
        ...student,
        dateOfBirth: "2012-01-01",
        courseForms: { ...courseForms, signatures: [signature] },
      }).blockers,
    ).toEqual([{ code: "course_form_guardian_missing", params: { formTitle: release.title } }]);
  });

  it("blocks while the training mark does not stand", () => {
    expect(
      calculateReadiness({ ...student, dateOfBirth: "1990-01-01", trainingMarkInvalid: true }),
    ).toEqual({ status: "blocked", blockers: [{ code: "training_mark_invalid" }] });
  });
});
