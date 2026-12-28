import { describe, expect, it } from "vitest";
import { calculateReadiness } from "@/lib/boarding/readiness";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import {
  type CourseFormSignature,
  outstandingCourseForms,
  type RequiredCourseForm,
} from "./course-forms";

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
const medical: RequiredCourseForm = {
  shopId: SHOP,
  formId: "form-medical",
  versionId: "medical-v1",
  version: 1,
  title: "Medical questionnaire",
  position: 1,
  medicalScreening: true,
};

const requirement = aTripRequirement({
  requiresWaiver: true,
  minimumCertificationLevel: null,
  requiredSpecialties: [],
});
const waiver = aWaiverRecord({
  status: "completed",
  signedAt: now,
  completedAt: now,
});

function signed(form: RequiredCourseForm): CourseFormSignature {
  return {
    shopId: SHOP,
    bookingId: BOOKING,
    personId: PERSON,
    formVersionId: form.versionId,
    signedAt: now,
    guardianSignedAt: null,
  };
}

function readinessWith(
  signatures: CourseFormSignature[],
  participantType: "diver" | "snorkeler" | "rider" = "diver",
) {
  return calculateReadiness({
    requirement,
    waiver,
    certifications: [],
    now,
    timezone: "America/New_York",
    dateOfBirth: "1990-01-01",
    participantType,
    courseForms: {
      shopId: SHOP,
      bookingId: BOOKING,
      personId: PERSON,
      required: [release, medical],
      signatures,
      timezone: "America/New_York",
    },
  });
}

describe("medical-screening course forms (#2337)", () => {
  it("blocks on every unsigned form, medical or not", () => {
    expect(readinessWith([]).blockers.map((b) => b.params?.formTitle)).toEqual([
      "Liability release",
      "Medical questionnaire",
    ]);
  });

  it("asks no course form of a snorkeler or rider on the session, medical or not (#2226)", () => {
    for (const type of ["snorkeler", "rider"] as const) {
      const result = readinessWith([], type);
      expect(result.blockers.filter((b) => b.code.startsWith("course_form_"))).toEqual([]);
    }
  });

  it("is ready once both are signed", () => {
    expect(readinessWith([signed(release), signed(medical)])).toEqual({
      status: "ready",
      blockers: [],
    });
  });

  it("still blocks on a medical form signed at an older version", () => {
    const result = readinessWith([
      signed(release),
      { ...signed(medical), formVersionId: "medical-v0" },
    ]);
    expect(result.blockers.map((b) => b.params?.formTitle)).toEqual(["Medical questionnaire"]);
  });
});

/**
 * **A medical statement is asked of everyone**: an
 * age bound on a medical-screening form is never honoured, whoever wrote it.
 */
describe("a medical-screening form with an age bound", () => {
  it("is still asked of an adult", () => {
    const bounded = { ...medical, maxAgeYears: 11, sessionFirstDay: "2026-10-20" };
    expect(
      outstandingCourseForms({
        shopId: SHOP,
        bookingId: BOOKING,
        personId: PERSON,
        required: [bounded],
        signatures: [],
        signer: { dateOfBirth: "1990-01-01", minorDeclared: false, timezone: "UTC" },
      }).map((form) => form.formId),
    ).toEqual([medical.formId]);
  });
});
