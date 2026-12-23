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
import { keysOf } from "@/lib/platform/typed-record";
import { decideCourseAdmission } from "@/lib/training/course-admission";
import type { TrainingDiveCourse, TrainingDiveReach } from "@/lib/training/training-mark";
import { aCertification } from "@/test/cards";
import { aNitroxCertification, aSpecialtyCertification } from "@/test/reviewed-cards";
import { aWaiverRecord } from "@/test/waiver-record";
import { PARTICIPANT_TYPES, type ParticipantType } from "./participant-types";
import { decideTripAdmission, type SelfDeclaration } from "./trip-admission";

const NOW = new Date("2031-07-01T12:00:00.000Z");
const COURSE_DATE = "2031-08-02";
const SIGNED_AT = new Date("2031-07-01T09:00:00.000Z");
const FINISHES_BEFORE_THE_TRIP = new Date("2031-07-20T16:00:00.000Z");

class Grid<Cell extends object> {
  constructor(private readonly cells: () => Iterable<Cell>) {}

  by<Axis extends object>(axis: readonly Axis[]): Grid<Cell & Axis> {
    const { cells } = this;
    return new Grid(function* () {
      for (const cell of cells()) for (const step of axis) yield { ...cell, ...step };
    });
  }

  [Symbol.iterator](): Iterator<Cell> {
    return this.cells()[Symbol.iterator]();
  }
}

const everyCell = new Grid(() => [{}]);
const BOTH = [false, true];

const levelCard = (
  level: CertificationLevel,
  status: "verified" | "pending",
  shape: { identifier?: string | null; selfDeclaredAt?: Date | null } = {},
): Certification =>
  aCertification({
    level,
    status,
    identifier: shape.identifier ?? null,
    selfDeclaredAt: shape.selfDeclaredAt ?? null,
  });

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
  aSpecialtyCertification({
    specialty: "deep",
    status: "verified",
    ...shape,
  });

const DEEP_CARDS: Record<string, readonly SpecialtyCertification[]> = {
  none: [],
  sighted: [deepCard({})],
  "awaiting review": [deepCard({ status: "pending" })],
  "imported, not yet confirmed": [deepCard({ importedAt: SIGNED_AT })],
};

const NITROX_CARDS: Record<string, readonly NitroxCertification[]> = {
  none: [],
  sighted: [aNitroxCertification({ status: "verified", selfDeclaredAt: null })],
  "ticked on a form": [
    aNitroxCertification({ status: "pending", identifier: null, selfDeclaredAt: SIGNED_AT }),
  ],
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

const SPECIALTY_SETS: ("deep" | "wreck")[][] = [[], ["deep"]];

const TRIP_DEMANDS: readonly (Demand & { minimumCertificationIsDefault: boolean })[] = [
  ...everyCell
    .by(
      ([null, "open_water", "advanced_open_water"] as const).map((minimumCertificationLevel) => ({
        minimumCertificationLevel,
      })),
    )
    .by(SPECIALTY_SETS.map((requiredSpecialties) => ({ requiredSpecialties })))
    .by(BOTH.map((requiresNitrox) => ({ requiresNitrox })))
    .by(BOTH.map((minimumCertificationIsDefault) => ({ minimumCertificationIsDefault }))),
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
  "sent, unsigned": aWaiverRecord({ status: "pending" }),
  "signed alone": aWaiverRecord({ ...SIGNED, guardianSignedAt: null }),
  "signed with a guardian": aWaiverRecord({ ...SIGNED, guardianSignedAt: SIGNED_AT }),
  "medical referral open": aWaiverRecord({
    status: "medical_review",
    signedAt: SIGNED_AT,
    medicalClearedAt: null,
    medicalClearanceDeclinedAt: null,
  }),
  "physician said no": aWaiverRecord({
    status: "medical_review",
    signedAt: SIGNED_AT,
    medicalClearedAt: null,
    medicalClearanceDeclinedAt: SIGNED_AT,
  }),
  "physician cleared": aWaiverRecord({
    status: "medical_review",
    signedAt: SIGNED_AT,
    medicalClearedAt: SIGNED_AT,
    medicalClearanceDeclinedAt: null,
  }),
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
  for (const cell of everyCell
    .by(PARTICIPANT_TYPES.map((participantType) => ({ participantType })))
    .by([null, ...TRIP_DEMANDS].map((trip) => ({ trip })))
    .by(SITE_DEMANDS.map((site) => ({ site })))
    .by(Object.keys(LEVEL_CARDS).map((levelCards) => ({ levelCards })))
    .by(Object.keys(DEEP_CARDS).map((deepCards) => ({ deepCards })))
    .by(Object.keys(NITROX_CARDS).map((nitroxCards) => ({ nitroxCards })))
    .by(Object.keys(DECLARED).map((declared) => ({ declared })))
    .by(BOTH.map((inTrainingToAdvanced) => ({ inTrainingToAdvanced })))
    .by(TRAINING_MARKS.map((mark) => ({ mark })))) {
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
  for (const cell of everyCell
    .by(PARTICIPANT_TYPES.map((participantType) => ({ participantType })))
    .by((["public", "staff"] as const).map((actor) => ({ actor })))
    .by(keysOf(COURSES).map((course) => ({ course })))
    .by(([null, "open_water"] as const).map((tripLevel) => ({ tripLevel })))
    .by(
      (["none", "open water, sighted", "advanced, number awaiting the agency"] as const).map(
        (levelCards) => ({ levelCards }),
      ),
    )
    .by(Object.keys(AGE_BANDS).map((ageBand) => ({ ageBand })))
    .by(BOTH.map((minorDeclared) => ({ minorDeclared })))
    .by(Object.keys(WAIVERS).map((waiver) => ({ waiver })))
    .by(BOTH.map((requiresWaiver) => ({ requiresWaiver })))
    .by((["unpaid", "deposit_paid", "refunded"] as const).map((payment) => ({ payment })))
    .by(BOTH.map((requiresPayment) => ({ requiresPayment })))
    .by(BOTH.map((identityUnconfirmed) => ({ identityUnconfirmed })))) {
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
