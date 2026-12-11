import { describe, expect, it } from "vitest";
import type {
  Certification,
  NitroxCertification,
  SpecialtyCertification,
  TripRequirement,
  WaiverRecord,
} from "@/db/schema";
import {
  type CertificationLevel,
  calculateReadiness,
  type SiteCertRequirement,
} from "@/lib/boarding/readiness";
import { decideCourseAdmission } from "@/lib/training/course-admission";
import type { TrainingDiveCourse, TrainingDiveReach } from "@/lib/training/training-mark";
import { PARTICIPANT_TYPES, type ParticipantType } from "./participant-types";
import { decideTripAdmission, type SelfDeclaration } from "./trip-admission";

const NOW = new Date("2031-07-01T12:00:00.000Z");
const COURSE_DATE = "2031-08-02";
const SIGNED_AT = new Date("2031-07-01T09:00:00.000Z");
const FINISHES_BEFORE_THE_TRIP = new Date("2031-07-20T16:00:00.000Z");

function* everyCell<T extends Record<string, readonly unknown[]>>(
  axes: T,
): Generator<{ [K in keyof T]: T[K][number] }> {
  const names = Object.keys(axes) as (keyof T)[];
  const at = names.map(() => 0);
  if (names.some((name) => axes[name]?.length === 0)) return;
  while (true) {
    yield Object.fromEntries(names.map((name, index) => [name, axes[name]?.[at[index] ?? 0]])) as {
      [K in keyof T]: T[K][number];
    };
    let carry = names.length - 1;
    while (carry >= 0) {
      const name = names[carry] as keyof T;
      at[carry] = (at[carry] ?? 0) + 1;
      if ((at[carry] ?? 0) < (axes[name]?.length ?? 0)) break;
      at[carry] = 0;
      carry -= 1;
    }
    if (carry < 0) return;
  }
}

const levelCard = (
  level: CertificationLevel,
  status: "verified" | "pending",
  shape: { identifier?: string | null; selfDeclaredAt?: Date | null } = {},
): Certification =>
  ({
    level,
    status,
    identifier: shape.identifier ?? null,
    selfDeclaredAt: shape.selfDeclaredAt ?? null,
  }) as Certification;

const LEVEL_CARDS: Record<string, readonly Certification[]> = {
  none: [],
  "open water, sighted": [levelCard("open_water", "verified", { identifier: "OW-1" })],
  "advanced, sighted": [levelCard("advanced_open_water", "verified", { identifier: "AOW-1" })],
  "advanced, number awaiting the agency": [
    levelCard("advanced_open_water", "pending", { identifier: "AOW-2" }),
  ],
  "advanced, said on a form with no number": [
    levelCard("advanced_open_water", "pending", { selfDeclaredAt: SIGNED_AT }),
  ],
  "open water sighted and advanced awaiting": [
    levelCard("open_water", "verified", { identifier: "OW-3" }),
    levelCard("advanced_open_water", "pending", { identifier: "AOW-3" }),
  ],
};

const deepCard = (shape: Partial<SpecialtyCertification>): SpecialtyCertification =>
  ({
    specialty: "deep",
    status: "verified",
    importedAt: null,
    reviewedAt: null,
    selfDeclaredAt: null,
    ...shape,
  }) as SpecialtyCertification;

const DEEP_CARDS: Record<string, readonly SpecialtyCertification[]> = {
  none: [],
  sighted: [deepCard({})],
  "awaiting review": [deepCard({ status: "pending" })],
  "imported, not yet confirmed": [deepCard({ importedAt: SIGNED_AT })],
};

const NITROX_CARDS: Record<string, readonly NitroxCertification[]> = {
  none: [],
  sighted: [{ status: "verified", selfDeclaredAt: null } as NitroxCertification],
  "ticked on a form": [{ status: "pending", selfDeclaredAt: SIGNED_AT } as NitroxCertification],
};

const DECLARED: Record<string, SelfDeclaration | undefined> = {
  nothing: undefined,
  "open water": { level: "open_water" },
  advanced: { level: "advanced_open_water" },
  "nitrox ticked": { nitrox: true },
};

type Demand = {
  minimumCertificationLevel: CertificationLevel | null;
  requiredSpecialties: ("deep" | "wreck")[];
  requiresNitrox: boolean;
};

const TRIP_DEMANDS: readonly (Demand & { minimumCertificationIsDefault: boolean })[] = [
  ...everyCell({
    minimumCertificationLevel: [null, "open_water", "advanced_open_water"] as const,
    requiredSpecialties: [[], ["deep"]] as ("deep" | "wreck")[][],
    requiresNitrox: [false, true],
    minimumCertificationIsDefault: [false, true],
  }),
];

const SITE_DEMANDS: readonly (SiteCertRequirement | null)[] = [
  null,
  {
    minimumCertificationLevel: "advanced_open_water",
    requiredSpecialties: [],
    requiresNitrox: false,
  },
  { minimumCertificationLevel: null, requiredSpecialties: ["deep"], requiresNitrox: true },
];

const TRAINING_MARKS: readonly ({ course: TrainingDiveCourse; reach: TrainingDiveReach } | null)[] =
  [
    null,
    { course: { minimumLevel: null, certifiesLevel: "open_water", intro: false }, reach: "site" },
    {
      course: { minimumLevel: null, certifiesLevel: "open_water", intro: false },
      reach: "default",
    },
    {
      course: { minimumLevel: "open_water", certifiesLevel: "advanced_open_water", intro: false },
      reach: "site",
    },
  ];

const SIGNED = { status: "completed", signedAt: SIGNED_AT, completedAt: SIGNED_AT } as const;

const WAIVERS: Record<string, WaiverRecord | null> = {
  none: null,
  "sent, unsigned": { status: "pending" } as WaiverRecord,
  "signed alone": { ...SIGNED, guardianSignedAt: null } as WaiverRecord,
  "signed with a guardian": { ...SIGNED, guardianSignedAt: SIGNED_AT } as WaiverRecord,
  "medical referral open": {
    status: "medical_review",
    signedAt: SIGNED_AT,
    medicalClearedAt: null,
    medicalClearanceDeclinedAt: null,
  } as WaiverRecord,
  "physician said no": {
    status: "medical_review",
    signedAt: SIGNED_AT,
    medicalClearedAt: null,
    medicalClearanceDeclinedAt: SIGNED_AT,
  } as WaiverRecord,
  "physician cleared": {
    status: "medical_review",
    signedAt: SIGNED_AT,
    medicalClearedAt: SIGNED_AT,
    medicalClearanceDeclinedAt: null,
  } as WaiverRecord,
};

const AGE_BANDS: Record<string, string | null> = {
  "no date of birth": null,
  adult: "1990-03-01",
  "eleven on the day": "2020-03-01",
  "nine on the day": "2022-03-01",
};

const COURSES = {
  "no course": null,
  "open to the uncertified, from ten": { minimumCertificationLevel: null, minimumAge: 10 },
  "open water first, from twelve": { minimumCertificationLevel: "open_water", minimumAge: 12 },
} as const;

const departureRequirement = (
  fields: Omit<TripRequirement, "createdAt" | "updatedAt" | "shopId" | "tripId">,
): TripRequirement => ({
  ...fields,
  shopId: "model-shop",
  tripId: "model-departure",
  createdAt: NOW,
  updatedAt: NOW,
});

type Tally = { cells: number; cleared: number; refused: number; clearedButRefused: string[] };

function tallied(): Tally {
  return { cells: 0, cleared: 0, refused: 0, clearedButRefused: [] };
}

function record(tally: Tally, cleared: boolean, admitted: boolean, cell: object) {
  tally.cells += 1;
  if (cleared) tally.cleared += 1;
  if (!admitted) tally.refused += 1;
  if (cleared && !admitted && tally.clearedButRefused.length < 5) {
    tally.clearedButRefused.push(JSON.stringify(cell));
  }
}

function walkTheCardGrid() {
  const tally = tallied();
  for (const cell of everyCell({
    participantType: PARTICIPANT_TYPES,
    trip: [null, ...TRIP_DEMANDS],
    site: SITE_DEMANDS,
    levelCards: Object.keys(LEVEL_CARDS),
    deepCards: Object.keys(DEEP_CARDS),
    nitroxCards: Object.keys(NITROX_CARDS),
    declared: Object.keys(DECLARED),
    inTrainingToAdvanced: [false, true],
    mark: TRAINING_MARKS,
  })) {
    const certifications = LEVEL_CARDS[cell.levelCards] ?? [];
    const specialtyCertifications = DEEP_CARDS[cell.deepCards] ?? [];
    const nitroxCertifications = NITROX_CARDS[cell.nitroxCards] ?? [];
    const readiness = calculateReadiness({
      timezone: "UTC",
      now: NOW,
      participantType: cell.participantType,
      requirement: cell.trip
        ? departureRequirement({ ...cell.trip, requiresWaiver: true, requiresPayment: false })
        : null,
      siteRequirement: cell.site,
      waiver: WAIVERS["signed alone"] ?? null,
      dateOfBirth: AGE_BANDS.adult,
      certifications,
      specialtyCertifications,
      nitroxCertifications,
      certificationsInTraining: cell.inTrainingToAdvanced
        ? [{ level: "advanced_open_water", finishesAt: FINISHES_BEFORE_THE_TRIP }]
        : [],
      trainingDive: cell.mark?.course ?? null,
      trainingDiveReach: cell.mark?.reach,
    });
    const admission = decideTripAdmission({
      participantType: cell.participantType,
      requirement: cell.trip,
      siteRequirement: cell.site,
      declared: DECLARED[cell.declared],
      evidence: {
        certifications,
        specialtyCertifications,
        nitroxCertifications,
        levelsInTraining: cell.inTrainingToAdvanced ? ["advanced_open_water"] : [],
        trainingDives: cell.mark ? [cell.mark.course] : [],
        trainingDiveReach: cell.mark?.reach,
      },
    });
    record(tally, readiness.status === "ready", admission.admitted, cell);
  }
  return tally;
}

function admittedByTheSale(cell: {
  participantType: ParticipantType;
  actor: "public" | "staff";
  course: keyof typeof COURSES;
  tripLevel: CertificationLevel | null;
  levelCards: string;
  identityUnconfirmed: boolean;
  dateOfBirth: string | null;
}): boolean {
  const course = COURSES[cell.course];
  const certifications = LEVEL_CARDS[cell.levelCards] ?? [];
  const courseRefusal = decideCourseAdmission({
    course: course && {
      agency: "PADI",
      isIntroCourse: false,
      poolSession: false,
      minimumCertificationLevel: course.minimumCertificationLevel,
      minimumAge: course.minimumAge,
    },
    student: cell.participantType === "diver",
    crew: { instructorCount: 1, assistantCount: 0 },
    studentsHeld: 0,
    actor: cell.actor,
    diver: { cards: certifications, dateOfBirth: cell.dateOfBirth },
    courseDate: COURSE_DATE,
  });
  if (courseRefusal !== null) return false;
  return decideTripAdmission({
    participantType: cell.participantType,
    courseSession: course !== null,
    requirement: course
      ? null
      : {
          minimumCertificationLevel: cell.tripLevel,
          minimumCertificationIsDefault: false,
          requiredSpecialties: [],
          requiresNitrox: false,
        },
    siteRequirement: null,
    identityUnconfirmed: cell.identityUnconfirmed,
    evidence: { certifications, specialtyCertifications: [], nitroxCertifications: [] },
  }).admitted;
}

function walkThePersonGrid() {
  const tally = tallied();
  for (const cell of everyCell({
    participantType: PARTICIPANT_TYPES,
    actor: ["public", "staff"] as const,
    course: Object.keys(COURSES) as (keyof typeof COURSES)[],
    tripLevel: [null, "open_water"] as const,
    levelCards: ["none", "open water, sighted", "advanced, number awaiting the agency"],
    ageBand: Object.keys(AGE_BANDS),
    minorDeclared: [false, true],
    waiver: Object.keys(WAIVERS),
    requiresWaiver: [false, true],
    payment: ["unpaid", "deposit_paid", "refunded"] as const,
    requiresPayment: [false, true],
    identityUnconfirmed: [false, true],
  })) {
    const course = COURSES[cell.course];
    const dateOfBirth = AGE_BANDS[cell.ageBand] ?? null;
    const readiness = calculateReadiness({
      timezone: "UTC",
      now: NOW,
      participantType: cell.participantType,
      requirement: departureRequirement({
        minimumCertificationLevel: course ? course.minimumCertificationLevel : cell.tripLevel,
        minimumCertificationIsDefault: false,
        requiredSpecialties: [],
        requiresNitrox: false,
        requiresWaiver: cell.requiresWaiver,
        requiresPayment: cell.requiresPayment,
      }),
      waiver: WAIVERS[cell.waiver] ?? null,
      certifications: LEVEL_CARDS[cell.levelCards] ?? [],
      paymentStatus: cell.payment,
      identityUnconfirmed: cell.identityUnconfirmed,
      dateOfBirth,
      minorDeclared: cell.minorDeclared,
      courseMinimumAge: course?.minimumAge ?? null,
      courseDate: COURSE_DATE,
    });
    const admitted = admittedByTheSale({ ...cell, dateOfBirth });
    record(tally, readiness.status === "ready", admitted, cell);
  }
  return tally;
}

describe("admission never refuses someone readiness would clear, in every cell of a small grid", () => {
  it("holds for every card, claim, course ahead and training mark against every trip and site demand", () => {
    const { clearedButRefused, ...walked } = walkTheCardGrid();

    expect(clearedButRefused).toEqual([]);
    expect(walked).toMatchInlineSnapshot(`
      {
        "cells": 518400,
        "cleared": 354112,
        "refused": 55542,
      }
    `);
  });

  it("holds for every age, guardian, waiver, medical, payment and identity state on a charter and a course", () => {
    const { clearedButRefused, ...walked } = walkThePersonGrid();

    expect(clearedButRefused).toEqual([]);
    expect(walked).toMatchInlineSnapshot(`
      {
        "cells": 145152,
        "cleared": 22944,
        "refused": 14112,
      }
    `);
  });
});
