import { inWaterCrewRole, type TripCrewAssignment } from "@/lib/crew-and-boats/crew-roles";

/**
 * The preflight checklist for a material manifest-affecting change. It is
 * deliberately pure so a UI, an API, and a future offline editor can all run
 * the same safety ritual before writing.
 */
export type ManifestChangeRiskCode =
  | "roster_member_dropped"
  | "capacity_below_roster"
  | "checkpoint_history_orphaned"
  | "course_without_instructor"
  | "no_crew_assigned"
  | "boarding_gate_changed";

export type ManifestChangeReview = {
  risks: { code: ManifestChangeRiskCode; blocking: boolean; detail: string }[];
  blocking: boolean;
};

export function reviewManifestChange(input: {
  currentBookingIds?: readonly string[];
  proposedBookingIds?: readonly string[];
  proposedCapacity?: number;
  recordedDiveCount?: number;
  proposedDiveCount?: number;
  courseRequiresInstructor?: boolean;
  /**
   * The crew the change would leave on the trip — each with the job they are
   * rostered to do here and the roles they hold shop-wide. "Has an instructor"
   * is decided by `inWaterCrewRole` (src/lib/crew-and-boats/crew-roles.ts), the one definition
   * (ADR 20260803-per-trip-crew-role), never by scanning `person_roles` here:
   * a shop-wide instructor rostered as this session's captain is driving the
   * boat, and a course session whose only instructor is on the helm has no
   * instructor (review 20260803, D8).
   *
   * Lapsed ratings are the caller's to pass (`lapsedRungs` on each member),
   * and this review reads them through that same rule. Its only callers today
   * are the crew editor's refusals in `src/db/trips/trips-crew.ts`, which pass none:
   * H-20260825-staff-credentials-renewal-clock keeps an assignment from ever being refused for a lapse, so those
   * refusals count the roster's claim while Today, the staffing week, the trip
   * page and the crew-request hint state the narrowed one (issue #2173).
   */
  proposedCrew?: readonly TripCrewAssignment[];
  boardingGateChanged?: boolean;
}): ManifestChangeReview {
  const risks: ManifestChangeReview["risks"] = [];
  const current = new Set(input.currentBookingIds ?? []);
  const proposed = new Set(input.proposedBookingIds ?? input.currentBookingIds ?? []);

  if ([...current].some((bookingId) => !proposed.has(bookingId))) {
    risks.push({
      code: "roster_member_dropped",
      blocking: true,
      detail: "An active booking would disappear from the manifest.",
    });
  }
  if (
    input.proposedCapacity !== undefined &&
    input.proposedCapacity < Math.max(current.size, proposed.size)
  ) {
    risks.push({
      code: "capacity_below_roster",
      blocking: true,
      detail: "Capacity would be lower than the active roster.",
    });
  }
  if (
    input.proposedDiveCount !== undefined &&
    input.recordedDiveCount !== undefined &&
    input.proposedDiveCount < input.recordedDiveCount
  ) {
    risks.push({
      code: "checkpoint_history_orphaned",
      blocking: true,
      detail: "A recorded roll-call checkpoint would no longer have a planned dive.",
    });
  }
  if (
    input.courseRequiresInstructor &&
    !(input.proposedCrew ?? []).some((member) => inWaterCrewRole(member) === "instructor")
  ) {
    risks.push({
      code: "course_without_instructor",
      blocking: true,
      detail: "A course session would have no assigned instructor.",
    });
  }
  if (input.proposedCrew && input.proposedCrew.length === 0) {
    risks.push({
      code: "no_crew_assigned",
      blocking: false,
      detail: "The boat has no assigned crew; coverage needs an explicit staff decision.",
    });
  }
  if (input.boardingGateChanged) {
    risks.push({
      code: "boarding_gate_changed",
      blocking: false,
      detail: "Every active diver must be rechecked against the new boarding requirements.",
    });
  }

  return { risks, blocking: risks.some((risk) => risk.blocking) };
}
