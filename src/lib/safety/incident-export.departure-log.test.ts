import { describe, expect, it } from "vitest";
import {
  baseInput,
  completedWaiver,
} from "@/test/substrate-fixtures/lib/incident-export-test-fixtures";
import { buildIncidentExport, type IncidentExportInput } from "./incident-export";

describe("buildIncidentExport surface intervals", () => {
  const dive = (diveNumber: number, enteredAt: string | null, exitedAt: string | null) => ({
    id: `d${diveNumber}`,
    diveNumber,
    actualSiteName: null,
    enteredAt: enteredAt ? new Date(enteredAt) : null,
    exitedAt: exitedAt ? new Date(exitedAt) : null,
    maxDepthMeters: null,
    observedConditions: null,
    notRecorded: [],
    recordedByName: "Captain Sol",
  });

  const intervals = (executedDives: ReturnType<typeof dive>[]) =>
    buildIncidentExport(
      baseInput({ executedDives } as Partial<IncidentExportInput>),
    ).executedDives.map((entry) => entry.surfaceIntervalMinutes);

  it("states the interval between two consecutive recorded dives", () => {
    expect(
      intervals([
        dive(1, "2026-08-04T13:00:00.000Z", "2026-08-04T13:40:00.000Z"),
        dive(2, "2026-08-04T15:10:00.000Z", "2026-08-04T15:45:00.000Z"),
      ]),
    ).toEqual([null, 90]);
  });

  it("states nothing when the dive before it was never recorded", () => {
    expect(
      intervals([
        dive(1, "2026-08-04T13:00:00.000Z", "2026-08-04T13:40:00.000Z"),
        dive(3, "2026-08-04T18:10:00.000Z", "2026-08-04T18:45:00.000Z"),
      ]),
    ).toEqual([null, null]);
  });

  /** Overlapping profiles are bad data, not a measured zero. */
  it("states nothing when two recorded dives overlap in time", () => {
    expect(
      intervals([
        dive(1, "2026-08-04T13:00:00.000Z", "2026-08-04T14:00:00.000Z"),
        dive(2, "2026-08-04T13:30:00.000Z", "2026-08-04T14:20:00.000Z"),
      ]),
    ).toEqual([null, null]);
  });

  it("states nothing when either end of the interval is unrecorded", () => {
    expect(
      intervals([
        dive(1, "2026-08-04T13:00:00.000Z", null),
        dive(2, "2026-08-04T15:10:00.000Z", "2026-08-04T15:45:00.000Z"),
      ]),
    ).toEqual([null, null]);
  });
});

/**
 * The clearance as the log states it.
 *
 * The document goes to an insurer, so what it may claim is the point: DiveDay
 * records the *shop's act* and the physician's own evaluation date, and never
 * asserts a clinical determination on a date that is really a data-entry stamp.
 */
describe("physician clearance on the departure log", () => {
  it("carries the evaluation date, the physician, and whether the form is on file", () => {
    const doc = buildIncidentExport(
      baseInput({
        diverEvidence: [
          {
            bookingId: "b1",
            certifications: [],
            specialtyCertifications: [],
            nitroxCertifications: [],
            waiver: completedWaiver({
              status: "medical_review",
              medicalReviewRequired: true,
              medicalClearedAt: new Date("2026-08-03T09:00:00.000Z"),
              medicalClearedByPersonId: "staff-1",
              medicalClearanceEvaluatedOn: "2026-08-02",
              medicalClearancePhysicianName: "Dr. Imani Reyes",
              medicalClearanceDocumentUrl: "https://media.example.com/medical-clearances/a.pdf",
            }),
            waiverMedicalClearedByName: "Dana Reyes",
          },
        ],
      }),
    );
    expect(doc.roster[0]?.waiver).toMatchObject({
      state: "complete",
      medicalClearedAt: "2026-08-03T09:00:00.000Z",
      medicalClearedByName: "Dana Reyes",
      medicalClearanceEvaluatedOn: "2026-08-02",
      medicalClearancePhysicianName: "Dr. Imani Reyes",
      medicalClearanceDocumentOnFile: true,
    });
  });

  it("states a refusal with its evidence, on the document an insurer reads", () => {
    // The negative finding is the one a claims reader asks for first, and it
    // must not be the weaker record of the two: stating "not cleared" with no
    // date, no clinician and no document beside it would be worse than saying
    // nothing.
    const doc = buildIncidentExport(
      baseInput({
        diverEvidence: [
          {
            bookingId: "b1",
            certifications: [],
            specialtyCertifications: [],
            nitroxCertifications: [],
            waiver: completedWaiver({
              status: "medical_review",
              medicalReviewRequired: true,
              medicalClearanceDeclinedAt: new Date("2026-08-03T09:00:00.000Z"),
              medicalClearanceDeclinedByPersonId: "staff-1",
              medicalClearanceEvaluatedOn: "2026-08-02",
              medicalClearancePhysicianName: "Dr. Imani Reyes",
              medicalClearanceDocumentUrl: "https://media.example.com/medical-clearances/no.pdf",
            }),
            waiverMedicalClearanceDeclinedByName: "Dana Reyes",
          },
        ],
      }),
    );
    expect(doc.roster[0]?.waiver).toMatchObject({
      state: "medical_not_cleared",
      // Never the clearance stamp: every consumer of this document reads that
      // one as "a physician said yes".
      medicalClearedAt: null,
      medicalClearedByName: null,
      medicalClearanceDeclinedAt: "2026-08-03T09:00:00.000Z",
      medicalClearanceDeclinedByName: "Dana Reyes",
      medicalClearanceEvaluatedOn: "2026-08-02",
      medicalClearancePhysicianName: "Dr. Imani Reyes",
      medicalClearanceDocumentOnFile: true,
    });
  });

  it("states nothing at all about a clearance nobody recorded", () => {
    const doc = buildIncidentExport(
      baseInput({
        diverEvidence: [
          {
            bookingId: "b1",
            certifications: [],
            specialtyCertifications: [],
            nitroxCertifications: [],
            waiver: completedWaiver({ status: "medical_review", medicalReviewRequired: true }),
            waiverMedicalClearedByName: "Dana Reyes",
          },
        ],
      }),
    );
    // Not "cleared by nobody" — absent. And the name is dropped with it: a
    // staff member who did not clear anybody is not named on this document.
    expect(doc.roster[0]?.waiver).toMatchObject({
      state: "medical_review",
      medicalClearedAt: null,
      medicalClearedByName: null,
      medicalClearanceDeclinedAt: null,
      medicalClearanceDeclinedByName: null,
      medicalClearanceEvaluatedOn: null,
      medicalClearanceDocumentOnFile: false,
    });
  });
});
