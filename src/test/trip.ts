import type { Trip } from "@/app/s/[shopSlug]/trips/[id]/_components/types";
import type { tripsWithDeleted } from "@/db/schema/trips";
import { aDiveSite } from "@/test/dive-briefing";

type Course = NonNullable<Trip["course"]>;
type DiveSite = NonNullable<Trip["diveSite"]>;

const MADE_AT = new Date("2026-06-01T12:00:00Z");
const STARTS_AT = new Date("2026-08-12T12:00:00Z");
const ENDS_AT = new Date("2026-08-12T16:00:00Z");

export function aCourse(overrides: Partial<Course> = {}): Course {
  return {
    id: "course-1",
    shopId: "shop-1",
    title: "Open Water Diver",
    agency: "padi",
    description: null,
    sourceTemplateSlug: null,
    sourceTemplateVersion: null,
    sourceTemplateSnapshot: null,
    slug: "open-water-diver",
    summary: null,
    overview: null,
    heroImageUrl: null,
    heroImageAlt: null,
    galleryPhotos: [],
    durationText: null,
    groupSizeText: null,
    minimumAge: null,
    prerequisiteNote: null,
    includes: [],
    excludes: [],
    scheduleDays: [],
    faqs: [],
    learningMaterials: [],
    priceCents: null,
    eLearningPriceCents: null,
    privatePriceCents: null,
    minimumCertificationLevel: null,
    certifiesLevel: null,
    isActive: true,
    isIntroCourse: false,
    nitroxCompatible: true,
    includedRentalKinds: [],
    includedPersonalGear: [],
    rowVersion: 0,
    createdAt: MADE_AT,
    ...overrides,
  };
}

export type TripOverrides = Omit<Partial<Trip>, "course" | "diveSite"> & {
  course?: Partial<Course> | null;
  diveSite?: Partial<DiveSite> | null;
};

export function aTrip(overrides: TripOverrides = {}): Trip {
  const { course = null, diveSite = null, ...rest } = overrides;
  const capacity = rest.capacity ?? 12;
  return {
    id: "trip-1",
    shopId: "shop-1",
    seriesId: null,
    seriesOccurrenceDate: null,
    lensId: null,
    courseId: null,
    title: "Two-Tank Reef",
    description: null,
    meetingPointLabel: null,
    meetingPointAddress: null,
    arrivalLandmark: null,
    arrivalParkingNote: null,
    arrivalTransitNote: null,
    arrivalLookFor: null,
    arrivalFirstInteraction: null,
    arrivalPhotoUrl: null,
    startsAt: STARTS_AT,
    endsAt: ENDS_AT,
    capacity,
    diverCapacity: null,
    wetsuitThicknessMm: null,
    plannedDives: 2,
    exceedsNoDecoLimits: false,
    priceCents: null,
    shopDefaultFields: [],
    snorkelerPriceCents: null,
    riderPriceCents: null,
    depositCents: null,
    cancellationWindowHours: null,
    minimumBookings: null,
    minimumDecisionHours: null,
    status: "scheduled",
    cancelledAt: null,
    conditionsHold: false,
    isPrivate: false,
    lunchAboard: false,
    selfGuided: false,
    diveMode: "boat",
    boatId: null,
    conditionsSummary: null,
    waterTemperatureC: null,
    visibilityMeters: null,
    surfaceConditions: null,
    conditionsUpdatedAt: null,
    recapShoutout: null,
    recapAutoSendPaused: false,
    recapAutoSendAt: null,
    revision: 0,
    offlineMeetingGeneration: 0,
    diversToldStartsAt: null,
    diversToldMeetingPoint: false,
    backOnUntoldAt: null,
    deletedAt: null,
    isRehearsal: false,
    rollCallAlertedAt: null,
    rollCallShoreAlertedAt: null,
    howItWentSentAt: null,
    createdAt: MADE_AT,
    sellableCapacity: capacity,
    boatCapacity: null,
    assignedCrewCount: 0,
    certifiedPassengers: null,
    certifiedTotalPersons: null,
    booked: 0,
    rosterSize: overrides.booked ?? 0,
    rosterDivers: 0,
    rosterSnorkelers: 0,
    ...rest,
    course: course === null ? null : aCourse(course),
    diveSite: diveSite === null ? null : aDiveSite(diveSite),
  };
}

type TripRow = typeof tripsWithDeleted.$inferSelect;

export function aTripRow(overrides: Partial<TripRow> = {}): TripRow {
  const {
    sellableCapacity: _sellableCapacity,
    boatCapacity: _boatCapacity,
    assignedCrewCount: _assignedCrewCount,
    certifiedPassengers: _certifiedPassengers,
    certifiedTotalPersons: _certifiedTotalPersons,
    booked: _booked,
    rosterSize: _rosterSize,
    rosterDivers: _rosterDivers,
    rosterSnorkelers: _rosterSnorkelers,
    course: _course,
    diveSite: _diveSite,
    ...trip
  } = aTrip();
  return {
    ...trip,
    courseTeachingNote: null,
    courseTeachingNoteRevision: 1,
    courseTeachingNoteDeletedAt: null,
    courseTeachingNoteAt: null,
    courseTeachingNoteByPersonId: null,
    ...overrides,
  };
}
