import { divemastersNeeded } from "@/features/crew-and-boats/divemaster-ratio";
import { mustExist } from "@/lib/platform/must-exist";
import type { CourseInquiryExperience } from "@/lib/training/course-inquiry";

/** A planning hint, not a safety or booking decision: only volunteered facts, never which boat is free. */
export type RequestAdvisorInput = {
  id: string;
  divers: number | null;
  experienceLevel: CourseInquiryExperience | null;
  courseId: string | null;
};

export type BoatAdvisorInput = {
  id: string;
  name: string;
  capacity: number;
};

export type RequestAdvice = {
  requestCount: number;
  estimatedDivers: number;
  suggestedCapacity: number;
  suggestedDepartureCount: number;
  /** Divemasters the suggested departure wants at the shop's target ratio. */
  suggestedDivemasters: number;
  experienceMix: Record<CourseInquiryExperience, number>;
  suggestedBoat: { id: string; name: string; capacity: number } | null;
  exceedsKnownBoats: boolean;
  strategy: "transparent-headcount-v1";
};

/** `hulls` is null for a shop that runs no boats, so the planner never names one. `diversPerDivemaster` is the shop's own target (`divemaster-ratio.ts`), which survives having no boat. */
export type DepartureShape = {
  hulls: readonly BoatAdvisorInput[] | null;
  diversPerDivemaster: number;
};

export const DEFAULT_DEPARTURE_CAPACITY = 12;
const MAX_DEPARTURE_CAPACITY = 60;

export type RequestAdvisor = (
  requests: readonly RequestAdvisorInput[],
  shape: DepartureShape,
) => RequestAdvice;

/**
 * A zero-cost baseline. A blank party size counts as one person; capacity rounds to six-seat steps, capped at the trip maximum.
 * With boats, the smallest that fits the group and its divemasters (boat capacity counts all occupants); without, one departure the size of the asking. Nothing here books, clears, chooses a real boat or rosters.
 */
export const transparentHeadcountAdvisor: RequestAdvisor = (requests, shape) => {
  const experienceMix: Record<CourseInquiryExperience, number> = {
    never: 0,
    tried: 0,
    certified: 0,
    lapsed: 0,
  };
  const estimatedDivers = requests.reduce((total, request) => {
    if (request.experienceLevel) experienceMix[request.experienceLevel] += 1;
    return total + Math.max(1, request.divers ?? 1);
  }, 0);
  const suggestedDivemasters = divemastersNeeded(estimatedDivers, shape.diversPerDivemaster);

  let suggestedCapacity = Math.min(
    MAX_DEPARTURE_CAPACITY,
    Math.max(DEFAULT_DEPARTURE_CAPACITY, Math.ceil(Math.max(estimatedDivers, 1) / 6) * 6),
  );
  let suggestedDepartureCount = Math.max(
    1,
    Math.ceil(estimatedDivers / DEFAULT_DEPARTURE_CAPACITY),
  );
  let suggestedBoat: { id: string; name: string; capacity: number } | null = null;
  let exceedsKnownBoats = false;

  if (shape.hulls === null) {
    // No hull: `exceedsKnownBoats` stays false and `suggestedBoat` null.
    suggestedCapacity = Math.min(MAX_DEPARTURE_CAPACITY, Math.max(1, estimatedDivers));
    suggestedDepartureCount = Math.max(1, Math.ceil(estimatedDivers / MAX_DEPARTURE_CAPACITY));
  } else if (shape.hulls.length > 0) {
    const sortedBoats = [...shape.hulls].sort((a, b) => a.capacity - b.capacity);
    const fittingBoat = sortedBoats.find(
      (boat) => boat.capacity >= estimatedDivers + suggestedDivemasters,
    );
    if (fittingBoat) {
      suggestedBoat = {
        id: fittingBoat.id,
        name: fittingBoat.name,
        capacity: fittingBoat.capacity,
      };
      suggestedCapacity = estimatedDivers;
      suggestedDepartureCount = 1;
    } else {
      exceedsKnownBoats = true;
      const largestBoat = mustExist(sortedBoats.at(-1), "the largest boat");
      const passengerPlaces = Math.max(1, largestBoat.capacity - suggestedDivemasters);
      suggestedCapacity = Math.min(suggestedCapacity, passengerPlaces);
      suggestedDepartureCount = Math.max(1, Math.ceil(estimatedDivers / passengerPlaces));
    }
  }

  return {
    requestCount: requests.length,
    estimatedDivers,
    suggestedCapacity,
    suggestedDepartureCount,
    // Crewed for the people who asked, never a suggested hull's empty seats.
    suggestedDivemasters,
    experienceMix,
    suggestedBoat,
    exceedsKnownBoats,
    strategy: "transparent-headcount-v1",
  };
};

export function adviseRequests(
  requests: readonly RequestAdvisorInput[],
  shape: DepartureShape,
  advisor: RequestAdvisor = transparentHeadcountAdvisor,
): RequestAdvice {
  return advisor(requests, shape);
}

/** So the Requests page and the schedule board plan against the same shape. */
export function departureShapeFor(
  shop: { hasBoatDiving: boolean; diversPerDivemaster: number },
  boats: readonly BoatAdvisorInput[],
): DepartureShape {
  return {
    hulls: shop.hasBoatDiving ? boats : null,
    diversPerDivemaster: shop.diversPerDivemaster,
  };
}
