import { describe, expect, it } from "vitest";
import { reviewManifestChange } from "./manifest-change-review";

describe("reviewManifestChange", () => {
  it("blocks dropping an active diver or shrinking below the live roster", () => {
    const review = reviewManifestChange({
      currentBookingIds: ["a", "b"],
      proposedBookingIds: ["a"],
      proposedCapacity: 1,
    });
    expect(review.blocking).toBe(true);
    expect(review.risks.map((risk) => risk.code)).toEqual([
      "roster_member_dropped",
      "capacity_below_roster",
    ]);
  });

  it("lets capacity match the roster and dives match what was counted, but not one fewer", () => {
    const codes = (input: Parameters<typeof reviewManifestChange>[0]) =>
      reviewManifestChange(input).risks.map((risk) => risk.code);
    const roster = { currentBookingIds: ["a", "b"] };
    expect(codes({ ...roster, proposedCapacity: 2 })).toEqual([]);
    expect(codes({ ...roster, proposedCapacity: 1 })).toEqual(["capacity_below_roster"]);
    expect(codes({ ...roster, proposedBookingIds: ["a", "b", "c"], proposedCapacity: 2 })).toEqual([
      "capacity_below_roster",
    ]);
    expect(codes({ recordedDiveCount: 2, proposedDiveCount: 2 })).toEqual([]);
    expect(codes({ recordedDiveCount: 2 })).toEqual([]);
    expect(codes({ proposedDiveCount: 0 })).toEqual([]);
    expect(codes({ proposedCrew: [{ shopRoles: ["captain"] }] })).toEqual([]);
  });

  it.each([
    ["roster_member_dropped", { currentBookingIds: ["a", "b"], proposedBookingIds: ["a"] }],
    ["capacity_below_roster", { currentBookingIds: ["a", "b"], proposedCapacity: 1 }],
    ["checkpoint_history_orphaned", { recordedDiveCount: 2, proposedDiveCount: 1 }],
    ["course_without_instructor", { courseRequiresInstructor: true }],
  ])("blocks on %s alone", (code, input) => {
    expect(reviewManifestChange(input)).toMatchObject({ blocking: true, risks: [{ code }] });
  });

  it("does not block on a changed boarding gate, or a roster that keeps everyone", () => {
    expect(reviewManifestChange({ boardingGateChanged: true })).toMatchObject({
      blocking: false,
      risks: [{ code: "boarding_gate_changed" }],
    });
    expect(
      reviewManifestChange({ currentBookingIds: ["a"], proposedBookingIds: ["b", "a"] }).risks,
    ).toEqual([]);
  });

  it("enumerates the course, checkpoint, and gate-change failure modes", () => {
    const review = reviewManifestChange({
      recordedDiveCount: 2,
      proposedDiveCount: 1,
      courseRequiresInstructor: true,
      proposedCrew: [{ shopRoles: ["captain"] }],
      boardingGateChanged: true,
    });
    expect(review.risks.map((risk) => risk.code)).toEqual([
      "checkpoint_history_orphaned",
      "course_without_instructor",
      "boarding_gate_changed",
    ]);
  });

  /**
   * "Has an instructor" is `inWaterCrewRole` (src/lib/crew-and-boats/crew-roles.ts), the one
   * definition — never a scan of `person_roles` here. A shop-wide instructor
   * rostered as *this session's captain* is driving the boat, and a course
   * session whose only instructor is on the helm has no instructor (review
   * 20260803, D8).
   */
  it("reads the job on this sailing, not the standing role, for the instructor check", () => {
    const rosteredAsCaptain = reviewManifestChange({
      courseRequiresInstructor: true,
      proposedCrew: [{ tripRole: "captain", shopRoles: ["instructor"] }],
    });
    expect(rosteredAsCaptain.risks.map((risk) => risk.code)).toContain("course_without_instructor");
    expect(
      reviewManifestChange({ courseRequiresInstructor: true }).risks.map((risk) => risk.code),
    ).toEqual(["course_without_instructor"]);
    expect(rosteredAsCaptain.blocking).toBe(true);
    // Unspecified stays the status quo: shop-wide inference, exactly as before.
    expect(
      reviewManifestChange({
        courseRequiresInstructor: true,
        proposedCrew: [{ shopRoles: ["instructor"] }],
      }).blocking,
    ).toBe(false);
    // And the roster can never mint a credential: rostering a deckhand as the
    // instructor buys the session nothing.
    expect(
      reviewManifestChange({
        courseRequiresInstructor: true,
        proposedCrew: [{ tripRole: "instructor", shopRoles: ["crew"] }],
      }).blocking,
    ).toBe(true);
  });

  /**
   * The review counts whatever claim its caller hands it: a member
   * carrying the rungs their ratings lapsed off is read through the same
   * `inWaterCrewRole` Today uses. The crew editor in `src/db/trips/trips-crew.ts`
   * hands it the roster's claim (no lapse) on purpose, because H-20260825-staff-credentials-renewal-clock keeps an
   * assignment from ever being refused for a lapse.
   */
  it("reads a lapsed instructor rating when the caller passes one", () => {
    const lapsed = reviewManifestChange({
      courseRequiresInstructor: true,
      proposedCrew: [{ tripRole: null, shopRoles: ["instructor"], lapsedRungs: ["instructor"] }],
    });
    expect(lapsed.risks.map((risk) => risk.code)).toContain("course_without_instructor");
    expect(
      reviewManifestChange({
        courseRequiresInstructor: true,
        proposedCrew: [{ tripRole: null, shopRoles: ["instructor"] }],
      }).blocking,
    ).toBe(false);
  });

  it("keeps an empty crew visible as a non-blocking operational gap", () => {
    expect(reviewManifestChange({ proposedCrew: [] })).toEqual({
      blocking: false,
      risks: [
        {
          code: "no_crew_assigned",
          blocking: false,
          detail: "The boat has no assigned crew; coverage needs an explicit staff decision.",
        },
      ],
    });
  });
});
