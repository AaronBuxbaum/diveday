import type { ReadinessByBooking } from "@/app/shop/[shopSlug]/trips/[id]/_components/types";
import { unavailableReadiness } from "@/lib/boarding/readiness";
import { aPerson } from "@/test/diver-profile";
import { aBooking } from "@/test/roster";
import { aTripRequirement } from "@/test/trip-requirement";

export type ReadinessRow = ReadinessByBooking extends Map<string, infer Row> ? Row : never;

export function aReadinessRow(overrides: Partial<ReadinessRow> = {}): ReadinessRow {
  return {
    booking: aBooking(),
    person: aPerson(),
    minorDeclaredSeats: [],
    personSealFailed: false,
    advisories: [],
    bookingWaiver: null,
    waiver: null,
    seatWaiver: { standing: "none", control: "none", refusalRetired: false },
    certifications: [],
    specialtyCertifications: [],
    nitroxCertifications: [],
    overriddenReferral: null,
    overriddenReferralAt: null,
    overriddenRefusal: null,
    owedCourseForms: [],
    paymentProvider: null,
    paymentStatus: null,
    riderMedicalHold: null,
    requirement: aTripRequirement(),
    siteRequirement: null,
    statedFree: false,
    trainingNoCardAsked: false,
    trainingSiteAttributionUnknown: false,
    readiness: unavailableReadiness(),
    ...overrides,
  };
}
