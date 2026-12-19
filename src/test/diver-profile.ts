import type { Person } from "@/db/schema/core";
import type { DiverProfile } from "@/features/people/diver-profile";
import type { BookableDiver } from "@/lib/people/diver-choice-types";

const MADE_AT = new Date("2026-06-01T12:00:00Z");

export function aPerson(overrides: Partial<Person> = {}): Person {
  return {
    id: "person-1",
    shopId: "shop-1",
    fullName: "Priya Sharma",
    staffPhotoPath: null,
    diverPhotoPath: null,
    diverPhotoSuppressed: false,
    email: null,
    phone: null,
    emergencyContactName: null,
    emergencyContactPhone: null,
    dateOfBirth: null,
    adultAttestedAt: null,
    adultAttestedByPersonId: null,
    diveInsurance: null,
    noCertificationDeclaredAt: null,
    noCertificationClearedAt: null,
    noCertificationClearedByPersonId: null,
    drysuitExperienceSeenAt: null,
    drysuitExperienceSeenByPersonId: null,
    drysuitExperienceSeenNote: null,
    lastDiveOn: null,
    lastDiveReportedOn: null,
    locale: null,
    spokenLanguages: [],
    crewPublicConsentAt: null,
    crewPublicName: null,
    publicStaffProfileEnabled: false,
    publicStaffProfile: null,
    courtesyEmailOptOutAt: null,
    deletedAt: null,
    anonymizedAt: null,
    anonymizedByPersonId: null,
    mergedIntoPersonId: null,
    mergedAt: null,
    mergedByPersonId: null,
    createdByBookingId: null,
    origin: "seed",
    createdAt: MADE_AT,
    ...overrides,
  };
}

export function aRentalFit(
  overrides: Partial<NonNullable<DiverProfile["rentalFit"]>> = {},
): NonNullable<DiverProfile["rentalFit"]> {
  return {
    id: "fit-1",
    shopId: "shop-1",
    personId: "person-1",
    rentsBcd: false,
    rentsRegulator: false,
    rentsWetsuit: false,
    rentsMask: false,
    rentsFins: false,
    rentsWeights: false,
    rentsDiveComputer: false,
    rentsGopro: false,
    rentsDrysuit: false,
    rentsHood: false,
    rentsGloves: false,
    rentsTorch: false,
    rentsSmb: false,
    bcdSize: null,
    wetsuitSize: null,
    drysuitSize: null,
    hoodSize: null,
    gloveSize: null,
    bootSize: null,
    finSize: null,
    weightPreference: null,
    divesDry: false,
    note: null,
    fitStatedAt: null,
    needsStaffFitAt: null,
    needsStaffFitNote: null,
    needsStaffFitBy: null,
    fitConfirmedAt: null,
    fitConfirmedBy: null,
    fitConfirmedItem: null,
    createdAt: MADE_AT,
    updatedAt: MADE_AT,
    ...overrides,
  };
}

export type DiverProfileOverrides = Omit<Partial<DiverProfile>, "person"> & {
  person?: Partial<Person>;
};

export function aDiverProfile(overrides: DiverProfileOverrides = {}): DiverProfile {
  const { person, ...rest } = overrides;
  return {
    person: aPerson(person),
    noCertificationClearedByName: null,
    adultAttestedByName: null,
    drysuitExperienceSeenByName: null,
    holdsStaffRole: false,
    friendsBrought: 0,
    certifications: [],
    specialtyCertifications: [],
    nitroxCertifications: [],
    rentalFit: null,
    bookings: [],
    orders: [],
    bookingPayments: [],
    priorVisits: [],
    waiver: { state: "none" },
    minorDeclared: false,
    medicalEarlierReferral: null,
    diverMedicalForm: null,
    waiverRequest: "not_sent",
    waiverSealFailed: false,
    waiverChannels: { email: "unknown", sms: "unknown", link: "unknown" },
    ...rest,
  };
}

export type BookableDiverOverrides = {
  person?: Partial<Person>;
  rentalFit?: BookableDiver["rentalFit"];
};

export function aBookableDiver(overrides: BookableDiverOverrides = {}): BookableDiver {
  return { person: aPerson(overrides.person), rentalFit: overrides.rentalFit ?? null };
}
