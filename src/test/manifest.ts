import type { TripManifest } from "@/lib/boarding/manifest-types";
import { unavailableReadiness } from "@/lib/boarding/readiness";
import type { MedicalWaiverMark } from "@/lib/waivers/waivers";
import { MANIFEST_TRIP_FACTS } from "@/test/substrate-fixtures/lib/manifest-test-fixtures";

type ManifestDiver = TripManifest["divers"][number];
type ManifestCrew = TripManifest["crew"][number];

const SIGNED_AT = new Date("2026-06-01T12:00:00Z");

export function aMedicalWaiverMark(overrides: Partial<MedicalWaiverMark> = {}): MedicalWaiverMark {
  return {
    at: SIGNED_AT,
    source: "digital",
    overriddenReferralAt: overrides.overriddenReferral?.at ?? null,
    overriddenReferral: null,
    overriddenRefusal: null,
    clearance: null,
    guardian: null,
    ...overrides,
  };
}

export function aManifestDiver(overrides: Partial<ManifestDiver> = {}): ManifestDiver {
  return {
    bookingId: "booking-1",
    fullName: "Priya Sharma",
    participantType: "diver",
    bookedAs: "diver",
    email: null,
    emergencyContactName: null,
    emergencyContactPhone: null,
    rentalFit: { state: "not_recorded" },
    nitroxRequested: false,
    checkedIn: false,
    readiness: unavailableReadiness(),
    rollCall: undefined,
    buddyAlert: null,
    ...overrides,
  };
}

export function aManifestCrewMember(overrides: Partial<ManifestCrew> = {}): ManifestCrew {
  return {
    id: "crew-1",
    fullName: "Keiko Tanaka",
    roles: ["divemaster"],
    standingRatings: [],
    emergencyContactName: null,
    emergencyContactPhone: null,
    buddyAlert: null,
    ...overrides,
  };
}

export function aTripManifest(overrides: Partial<TripManifest> = {}): TripManifest {
  return {
    trip: {
      ...MANIFEST_TRIP_FACTS,
      id: "trip-1",
      title: "Two-Tank Reef",
      startsAt: new Date("2026-07-20T12:00:00.000Z"),
      endsAt: new Date("2026-07-20T16:00:00.000Z"),
      plannedDives: 2,
    },
    checkpoint: "departure",
    crew: [],
    completeness: {
      complete: false,
      diversAccountedFor: false,
      crewAccountedFor: false,
      reason: "no_divers",
      crewReason: "crew_none_assigned",
      crewCounts: { crewAssigned: 0, crewAwaiting: 0, crewNotBackAboard: 0, crewAshore: 0 },
    },
    divers: [],
    summary: {
      totalDivers: 0,
      ready: 0,
      blocked: 0,
      boarded: 0,
      notBoarded: 0,
      notBackAboard: 0,
      awaiting: 0,
      unaccountedFor: 0,
      overCapacity: 0,
      overBoatCapacity: 0,
      notHere: 0,
    },
    ...overrides,
  };
}
