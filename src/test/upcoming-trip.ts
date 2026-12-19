import type { UpcomingTrips } from "@/app/s/[shopSlug]/_components/schedule-view";
import { aDiveSite } from "@/test/dive-briefing";
import { aCourse, aTrip } from "@/test/trip";

type UpcomingTrip = UpcomingTrips[number];
type BoardCourse = NonNullable<UpcomingTrip["course"]>;
type BoardSite = NonNullable<UpcomingTrip["diveSite"]>;

export function aBoardCourse(overrides: Partial<BoardCourse> = {}): BoardCourse {
  const {
    excludes: _excludes,
    faqs: _faqs,
    galleryPhotos: _galleryPhotos,
    includes: _includes,
    learningMaterials: _learningMaterials,
    overview: _overview,
    scheduleDays: _scheduleDays,
    sourceTemplateSnapshot: _sourceTemplateSnapshot,
    ...course
  } = aCourse();
  return { ...course, ...overrides };
}

export function aBoardSite(overrides: Partial<BoardSite> = {}): BoardSite {
  const { templateUpdateUndo: _templateUpdateUndo, ...site } = aDiveSite();
  return { ...site, ...overrides };
}

export type UpcomingTripOverrides = Omit<Partial<UpcomingTrip>, "course" | "diveSite"> & {
  course?: Partial<BoardCourse> | null;
  diveSite?: Partial<BoardSite> | null;
};

export function anUpcomingTrip(overrides: UpcomingTripOverrides = {}): UpcomingTrip {
  const { course = null, diveSite = null, ...rest } = overrides;
  const {
    bookedSnorkelers: _bookedSnorkelers,
    certifiedPassengers: _certifiedPassengers,
    certifiedTotalPersons: _certifiedTotalPersons,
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
    sellableCapacity: rest.capacity ?? trip.capacity,
    ...rest,
    course: course === null ? null : aBoardCourse(course),
    diveSite: diveSite === null ? null : aBoardSite(diveSite),
  };
}
