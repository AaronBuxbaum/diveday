import { calculateReadiness, type ReadinessBlockerCode } from "@/lib/boarding/readiness";
import { guardianSignatureMissing } from "@/lib/people/guardian";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { seatWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import type { ReleaseLapse } from "@/lib/waivers/waivers";
import { aPerson } from "@/test/diver-profile";
import { aReadinessRow, type ReadinessRow } from "@/test/readiness-row";
import { aBooking } from "@/test/roster";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";

const SIGNED_AT = new Date("2026-08-20T15:00:00Z");
const REFUSED_AT = new Date("2026-08-22T15:00:00Z");
const TIMEZONE = "America/New_York";

type Release = ReturnType<typeof aWaiverRecord>;

export function aSignedRelease(overrides: Partial<Release> = {}): Release {
  return aWaiverRecord({
    id: "w-1",
    signatureMethod: "typed_consent",
    signedVia: "release_link",
    signedAt: SIGNED_AT,
    medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    ...overrides,
  });
}

export function anOpenRelease(overrides: Partial<Release> = {}): Release {
  return aWaiverRecord({ id: "w-open", ...overrides, status: "pending" });
}

export function aReferredRelease(overrides: Partial<Release> = {}): Release {
  const answers = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);
  return aSignedRelease({
    id: "w-referred",
    medicalAnswers: { ...answers, responses: { ...answers.responses, q3: true } },
    ...overrides,
    status: "medical_review",
    medicalReviewRequired: true,
  });
}

export function aRefusedRelease(overrides: Partial<Release> = {}): Release {
  return aReferredRelease({
    id: "w-refused",
    medicalClearanceDeclinedAt: REFUSED_AT,
    medicalClearanceDeclinedByPersonId: "staff-1",
    medicalClearanceEvaluatedOn: "2026-08-21",
    medicalClearancePhysicianName: "Dr. Okafor",
    ...overrides,
  });
}

type SeatFacts = Partial<ReadinessRow> & { releaseLapse?: ReleaseLapse; ownLapsed?: boolean };

const RELEASE_BY_BLOCKER: readonly [ReadinessBlockerCode, () => Release | null][] = [
  ["waiver_not_sent", () => null],
  ["waiver_lapsed", () => null],
  ["waiver_runs_out", () => null],
  ["waiver_pending", () => anOpenRelease()],
  ["medical_review", () => aReferredRelease()],
  ["medical_not_cleared", () => aRefusedRelease()],
];

const LAPSE_BY_BLOCKER: Partial<Record<ReadinessBlockerCode, ReleaseLapse>> = {
  waiver_lapsed: "lapsed",
  waiver_runs_out: "before_trip",
};

function releaseFor(blockers: readonly ReadinessBlockerCode[]): Release | null {
  const named = RELEASE_BY_BLOCKER.find(([code]) => blockers.includes(code));
  return named ? named[1]() : aSignedRelease();
}

function lapseFor(blockers: readonly ReadinessBlockerCode[]): ReleaseLapse | null {
  for (const code of blockers) {
    const lapse = LAPSE_BY_BLOCKER[code];
    if (lapse) return lapse;
  }
  return null;
}

export function aSeatReadiness(
  blockers: readonly ReadinessBlockerCode[] = [],
  { releaseLapse = lapseFor(blockers) ?? undefined, ownLapsed = false, ...facts }: SeatFacts = {},
): ReadinessRow {
  const waiver = facts.waiver === undefined ? releaseFor(blockers) : facts.waiver;
  const seat = aReadinessRow({
    booking: aBooking({
      identityUnconfirmedAt: blockers.includes("identity_unconfirmed") ? SIGNED_AT : null,
    }),
    person: aPerson({
      dateOfBirth: blockers.includes("guardian_signature_missing") ? "2013-01-01" : null,
    }),
    requirement: aTripRequirement({
      minimumCertificationLevel: blockers.includes("certification_missing") ? "open_water" : null,
      requiresPayment: blockers.includes("payment_due"),
    }),
    paymentStatus: blockers.includes("payment_due") ? "unpaid" : "paid",
    bookingWaiver: waiver,
    ...facts,
    waiver,
  });
  const signer = {
    dateOfBirth: seat.person.dateOfBirth,
    minorDeclared: seat.booking.minorDeclaredAt !== null,
    timezone: TIMEZONE,
  };
  const readiness = calculateReadiness({
    requirement: seat.requirement,
    siteRequirement: seat.siteRequirement,
    waiver,
    waiverSealFailed: seat.personSealFailed,
    releaseLapse,
    certifications: seat.certifications,
    specialtyCertifications: seat.specialtyCertifications,
    nitroxCertifications: seat.nitroxCertifications,
    paymentStatus: seat.paymentStatus,
    paidOnlyExtras: seat.paidOnlyExtras,
    identityUnconfirmed: seat.booking.identityUnconfirmedAt !== null,
    participantType: seat.booking.participantType,
    statedFree: seat.statedFree,
    ...signer,
  });
  const found = readiness.blockers.map(({ code }) => code);
  if ([...found].sort().join() !== [...blockers].sort().join())
    throw new Error(`these facts give [${found.join(", ")}], not [${blockers.join(", ")}]`);
  return {
    ...seat,
    readiness,
    seatWaiver:
      facts.seatWaiver ??
      seatWaiverStanding({
        effective: waiver,
        own: seat.bookingWaiver,
        releaseLapse: releaseLapse ?? null,
        guardianMissing: waiver !== null && guardianSignatureMissing(waiver, signer),
        ownLapsed,
        sealFailed: seat.personSealFailed,
      }),
  };
}
