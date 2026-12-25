import type { ReadinessByBooking } from "@/app/shop/[shopSlug]/trips/[id]/_components/types";
import { unavailableReadiness } from "@/lib/boarding/readiness";
import { seatWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import { aPerson } from "@/test/diver-profile";
import { aBooking } from "@/test/roster";
import { aTripRequirement } from "@/test/trip-requirement";

export type ReadinessRow = ReadinessByBooking extends Map<string, infer Row> ? Row : never;

export function aReadinessRow(overrides: Partial<ReadinessRow> = {}): ReadinessRow {
  const seatWaiver =
    overrides.seatWaiver ??
    seatWaiverStanding({
      effective: overrides.waiver ?? null,
      own: overrides.bookingWaiver ?? null,
      releaseLapse: null,
      guardianMissing: false,
      ownLapsed: false,
      sealFailed: overrides.personSealFailed ?? false,
    });
  return {
    booking: aBooking(),
    person: aPerson(),
    minorDeclaredSeats: [],
    personSealFailed: false,
    advisories: [],
    bookingWaiver: null,
    waiver: null,
    certifications: [],
    specialtyCertifications: [],
    nitroxCertifications: [],
    overriddenReferral: null,
    overriddenReferralAt: null,
    overriddenRefusal: null,
    owedCourseForms: [],
    paymentProvider: null,
    paidByHandToo: false,
    paymentStatus: null,
    paidOnlyExtras: false,
    riderMedicalHold: null,
    requirement: aTripRequirement(),
    siteRequirement: null,
    statedFree: false,
    trainingNoCardAsked: false,
    trainingSiteAttributionUnknown: false,
    readiness: unavailableReadiness(),
    ...overrides,
    seatWaiver,
  };
}
