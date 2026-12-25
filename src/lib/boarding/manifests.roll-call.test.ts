import { describe, expect, it } from "vitest";
import {
  boardedAt,
  crewMember,
  notBoardedAt,
  SOLD_AS_DIVER,
  trip,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import type { ManifestDiverInput } from "./manifest-types";
import {
  blockedAtDock,
  buildTripManifest,
  crewIsAccountedFor,
  crewRollCallCounts,
  type RollCallRecord,
  rollCallCompleteness,
  rollCallRecordedTone,
  rollCallRowState,
} from "./manifests";
import { record } from "./manifests.test-support";

/**
 * DOM-H1. Crew are the people most reliably in the water and were not part of
 * the head count at all — a checkpoint with every booked diver counted read
 * "roll call complete" with a divemaster still down. These are the rules that
 * stop it, and this is the *only* definition of complete: both the live
 * manifest and the offline copy consume this one function.
 */
describe("rollCallCompleteness — the crew half of the head count (DOM-H1)", () => {
  /**
   * A crew list of `assigned` people, built from the outcomes the checkpoint
   * cares about. `rollCallCompleteness` takes the **list**, never counts: the
   * crew fields used to be optional numbers defaulting to 0, so a caller who
   * forgot the per-person figures got `complete: true` with nobody named and
   * the compiler said nothing (D7).
   */
  const crewOf = ({
    assigned,
    awaiting = 0,
    notBackAboard = 0,
    ashore = 0,
  }: {
    assigned: number;
    awaiting?: number;
    notBackAboard?: number;
    ashore?: number;
  }) =>
    Array.from({ length: assigned }, (_, index) => {
      if (index < awaiting) return {};
      if (index < awaiting + notBackAboard) return { rollCall: notBoardedAt() };
      if (index < awaiting + notBackAboard + ashore) {
        return { rollCall: { ...notBoardedAt(), implied: true } };
      }
      return { rollCall: boardedAt() };
    });
  /** Everyone assigned is aboard — the ordinary case the crew rules ride on. */
  const allAboard = (assigned: number) => crewOf({ assigned });

  it("answers the same as `crewIsAccountedFor` on every crew shape", () => {
    // **The extraction cannot regress**. The evening's homecoming
    // line calls the extracted predicate and the manifest calls this function;
    // two answers to "is the crew accounted for" is exactly the drift that let
    // the shop home say every boat was home over a boat whose manifest said
    // `crew_awaiting`.
    const shapes = [
      { assigned: 0 },
      { assigned: 2 },
      { assigned: 2, awaiting: 1 },
      { assigned: 2, awaiting: 2 },
      { assigned: 2, notBackAboard: 1 },
      { assigned: 2, ashore: 2 },
      { assigned: 3, ashore: 1 },
      { assigned: 3, awaiting: 1, notBackAboard: 1 },
    ];
    for (const checkpoint of ["departure", "after_dive_2"] as const) {
      for (const shape of shapes) {
        const crew = crewOf(shape);
        expect(crewIsAccountedFor(checkpoint, crew)).toBe(
          rollCallCompleteness({
            checkpoint,
            totalDivers: 6,
            awaiting: 0,
            notBackAboard: 0,
            crew,
          }).crewAccountedFor,
        );
      }
    }
  });

  it("reads complete only once divers and crew are both accounted for", () => {
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 6,
        awaiting: 0,
        notBackAboard: 0,
        crew: allAboard(2),
      }),
    ).toMatchObject({
      complete: true,
      crewAccountedFor: true,
      reason: null,
      crewReason: null,
    });
  });

  it("keeps the diver rules first: an awaiting diver outranks any crew state", () => {
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 6,
        awaiting: 1,
        notBackAboard: 0,
        crew: allAboard(2),
      }),
    ).toMatchObject({ complete: false, reason: "divers_awaiting" });
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 0,
        awaiting: 0,
        notBackAboard: 0,
        crew: allAboard(2),
      }),
    ).toMatchObject({ complete: false, reason: "no_divers" });
  });

  /**
   * The crew panel on both manifests reads `crewReason`, never `reason`. With a
   * diver still awaiting, `reason` is `divers_awaiting`, and a panel keyed off
   * it would quietly say nothing on a boat where a named crew member has been
   * recorded as not back aboard.
   */
  it("states the crew half's own reason even while a diver reason ranks above it", () => {
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 6,
        awaiting: 1,
        notBackAboard: 0,
        crew: crewOf({ assigned: 2, notBackAboard: 1 }),
      }),
    ).toMatchObject({ reason: "divers_awaiting", crewReason: "crew_not_back_aboard" });
  });

  /**
   * The one rule that survived the removal of the typed crew count (ADR
   * 20260804-crew-roll-call-is-per-person): an empty crew list is a scheduling
   * gap, not evidence that nobody else was aboard. Auto-completing on it would
   * hand back a silent pass on exactly the trips whose crew data is worst.
   */
  it("treats a trip with zero assigned crew as an open checkpoint, not a free pass", () => {
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: [],
      }),
    ).toMatchObject({
      complete: false,
      crewAccountedFor: false,
      reason: "crew_none_assigned",
      crewReason: "crew_none_assigned",
    });
    // Naming even one person who sailed closes it.
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: allAboard(1),
      }),
    ).toMatchObject({ complete: true, crewAccountedFor: true, reason: null });
  });

  /**
   * Three crew rostered,
   * Ana calls in sick. The crew mark her `not_boarded` at departure — the
   * correct thing, and it carries forward — and the checkpoint closes on the
   * two who sailed. Under the old typed count this trip read "crew short" at
   * every checkpoint forever, and the only exits were a false number or
   * deleting Ana from the crew, which erases her roll-call history.
   */
  it("closes on a crew member recorded ashore at the dock, at this and every later checkpoint", () => {
    const ashoreAtDeparture = rollCallCompleteness({
      checkpoint: "departure",
      totalDivers: 4,
      awaiting: 0,
      notBackAboard: 0,
      crew: crewOf({ assigned: 3, ashore: 1 }),
    });
    expect(ashoreAtDeparture.crewCounts).toMatchObject({
      crewAssigned: 3,
      crewAshore: 1,
      crewAwaiting: 0,
    });
    expect(ashoreAtDeparture).toMatchObject({
      complete: true,
      crewAccountedFor: true,
      reason: null,
    });
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 3, ashore: 1 }),
      }),
    ).toMatchObject({ complete: true, reason: null });
  });

  it("does NOT close when the whole crew is recorded ashore — nobody is on the boat", () => {
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 2, ashore: 2 }),
      }),
    ).toMatchObject({
      complete: false,
      crewAccountedFor: false,
      reason: "crew_none_aboard",
      crewReason: "crew_none_aboard",
    });
    // One hand aboard is all it takes — the rule is "somebody rostered is on
    // the boat", not "everybody is".
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 3, ashore: 2 }),
      }),
    ).toMatchObject({ complete: true, crewAccountedFor: true, reason: null });
  });

  it("ranks a missing person and an uncalled crew member above an empty boat", () => {
    // Somebody stated as not back is the loudest thing on the page, even
    // though the rest of the crew being ashore also leaves nobody aboard.
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 2, ashore: 1, notBackAboard: 1 }),
      }),
    ).toMatchObject({ complete: false, reason: "crew_not_back_aboard" });
    // An untapped button outranks it too: until everyone has a result, "nobody
    // is aboard" is not yet a thing the boat has actually said.
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 2, ashore: 1, awaiting: 1 }),
      }),
    ).toMatchObject({ complete: false, reason: "crew_awaiting" });
  });

  it("never lets an after-dive “did not come back” read as accounted for", () => {
    // The one `not_boarded` that must *not* reconcile: after a dive it means
    // "did not return to the boat", so the checkpoint stays open.
    const counts = crewRollCallCounts("after_dive_1", crewOf({ assigned: 3, notBackAboard: 1 }));
    expect(counts).toMatchObject({ crewAssigned: 3, crewAshore: 0, crewNotBackAboard: 1 });
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 3, notBackAboard: 1 }),
      }),
    ).toMatchObject({ complete: false, reason: "crew_not_back_aboard" });
  });

  /**
   * DOM-H1, the per-person half (ADR 20260803-per-person-crew-roll-call, ADR
   * 20260804-crew-roll-call-is-per-person). This is now the *whole* crew rule:
   * every crew member the trip names needs a result of their own. The typed
   * "how many crew are aboard" count that used to sit beside it named nobody —
   * "3 of 3 aboard" could never tell the boat that the third body was the
   * deckhand rather than the divemaster who has not surfaced.
   */
  it("keeps the checkpoint open when a named crew member has no result of their own", () => {
    expect(
      rollCallCompleteness({
        checkpoint: "departure",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 3, awaiting: 1 }),
      }),
    ).toMatchObject({ complete: false, crewAccountedFor: false, reason: "crew_awaiting" });
  });

  it("makes a crew member recorded as not back aboard the loudest reason on the boat", () => {
    // Ranked above every other crew reason: a human has stated that somebody
    // who was in the water has not come back.
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 2, notBackAboard: 1 }),
      }),
    ).toMatchObject({ complete: false, crewAccountedFor: false, reason: "crew_not_back_aboard" });
    // It outranks a crew member nobody has tapped yet, on the same boat.
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 0,
        crew: crewOf({ assigned: 3, awaiting: 1, notBackAboard: 1 }),
      }),
    ).toMatchObject({ complete: false, reason: "crew_not_back_aboard" });
    // But a diver still in the water outranks it — divers stay first, which is
    // the ordering the surfaces above have always relied on.
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 4,
        awaiting: 0,
        notBackAboard: 1,
        crew: crewOf({ assigned: 2, notBackAboard: 1 }),
      }),
    ).toMatchObject({ reason: "divers_not_back_aboard", crewReason: "crew_not_back_aboard" });
  });

  it("does not let a diver recorded as not back aboard close the checkpoint", () => {
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 6,
        awaiting: 0,
        notBackAboard: 1,
        crew: allAboard(2),
      }),
    ).toMatchObject({
      complete: false,
      crewAccountedFor: true,
      reason: "divers_not_back_aboard",
    });
  });

  it("names the missing diver ahead of a clerical gap on the same boat", () => {
    // Same precedence `listRollCallGaps` uses (`missing_diver` outranks
    // `after_dive_uncounted`): a stated "they didn't come back" is not allowed
    // to hide behind "three still to call".
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: 6,
        awaiting: 3,
        notBackAboard: 1,
        crew: [],
      }),
    ).toMatchObject({ complete: false, reason: "divers_not_back_aboard" });
  });

  it("is the definition buildTripManifest derives, so no surface can invent its own", () => {
    const withCrew = (crew: Parameters<typeof buildTripManifest>[0]["crew"]) =>
      buildTripManifest({
        trip,
        crew,
        divers: [
          {
            ...SOLD_AS_DIVER,
            bookingId: "booking-1",
            fullName: "Priya Sharma",
            email: null,
            emergencyContactName: null,
            emergencyContactPhone: null,
            readiness: { status: "ready", blockers: [] },
            rentalFit: { state: "own_kit" as const },
            nitroxRequested: false,
            checkedIn: true,
            rollCall: boardedAt(),
          },
        ],
      });

    // Every diver boarded — the old inline rule (`totalDivers > 0 && awaiting
    // === 0`, written twice at the UI layer) called this complete.
    const noCrew = withCrew([]);
    expect(noCrew.summary.awaiting).toBe(0);
    expect(noCrew.completeness).toMatchObject({
      complete: false,
      reason: "crew_none_assigned",
    });
    expect(
      withCrew([
        crewMember({
          id: "crew-1",
          fullName: "Dana Reyes",
          roles: ["captain"],
          rollCall: boardedAt(),
        }),
      ]).completeness.complete,
    ).toBe(true);
  });

  /**
   * `buildTripManifest` derives the crew half from the crew list itself, so a
   * caller cannot hand it a verdict that disagrees with the people on the list.
   */
  it("derives the crew counts from the crew list, not from a caller-supplied number", () => {
    const build = (crewRollCall: RollCallRecord | undefined, checkpoint?: "after_dive_1") =>
      buildTripManifest({
        trip,
        checkpoint,
        crew: [
          crewMember({
            id: "crew-1",
            fullName: "Dana Reyes",
            roles: ["captain"],
            rollCall: boardedAt(),
          }),
          crewMember({
            id: "crew-2",
            fullName: "Ana Vidal",
            roles: ["divemaster"],
            rollCall: crewRollCall,
          }),
        ],
        divers: [
          {
            ...SOLD_AS_DIVER,
            bookingId: "booking-1",
            fullName: "Priya Sharma",
            email: null,
            emergencyContactName: null,
            emergencyContactPhone: null,
            readiness: { status: "ready", blockers: [] },
            rentalFit: { state: "own_kit" as const },
            nitroxRequested: false,
            checkedIn: true,
            rollCall: boardedAt(),
          },
        ],
      });

    // The divemaster nobody has tapped keeps it open.
    expect(build(undefined).completeness).toMatchObject({
      complete: false,
      reason: "crew_awaiting",
    });
    expect(build(boardedAt()).completeness).toMatchObject({ complete: true, reason: null });
    // And after a dive, "not boarded" against her means she has not come back.
    expect(build(notBoardedAt(), "after_dive_1").completeness).toMatchObject({
      complete: false,
      reason: "crew_not_back_aboard",
    });
  });
});

describe("rollCallRecordedTone", () => {
  it("has no tone until somebody has said something", () => {
    // The caller owns what an untouched row looks like, because a diver's
    // depends on readiness at the dock and a crew member's never does.
    expect(rollCallRecordedTone(rollCallRowState("departure", undefined))).toBeNull();
  });

  it("tells a dock-side 'never left' apart from the aboard result", () => {
    // The regression this pins: the offline manifest keyed its *boarded* fill
    // off "any result exists", so a diver recorded **not boarded** at the dock
    // rendered in the aboard colour — green, on the one screen a captain reads
    // to decide who is on the boat.
    expect(rollCallRecordedTone(rollCallRowState("departure", record("not_boarded")))).toBe(
      "notBoarded",
    );
    expect(rollCallRecordedTone(rollCallRowState("departure", record("boarded")))).toBe("boarded");
  });

  it("never calls a dock-side absence a missing diver", () => {
    // At departure `not_boarded` means "never left", which is benign — the
    // loudest tone on the page is reserved for an after-dive non-return.
    expect(rollCallRowState("departure", record("not_boarded")).notBackAboard).toBe(false);
  });

  it("promotes an after-dive non-return above every other result", () => {
    const state = rollCallRowState("after_dive_1", record("not_boarded"));
    expect(state.notBackAboard).toBe(true);
    expect(rollCallRecordedTone(state)).toBe("notBackAboard");
  });

  it("separates a carried-forward absence from one stated here", () => {
    // A diver who never left the dock is accounted for at every later
    // checkpoint, not missing from it — and the quieter tone says so.
    const carried = rollCallRowState("after_dive_1", record("not_boarded", true));
    expect(carried.notBackAboard).toBe(false);
    expect(carried.recordedHere).toBe(false);
    expect(rollCallRecordedTone(carried)).toBe("notBoardedImplied");
  });
});

describe("a diver whose marks disagree", () => {
  const counts = (
    checkpoint: "departure" | "after_dive_1",
    marks: Partial<ManifestDiverInput> = {
      rollCall: { ...notBoardedAt(), evidenceConflict: true },
    },
  ) =>
    buildTripManifest({
      trip,
      checkpoint,
      crew: [
        crewMember({
          id: "cap",
          fullName: "Dana Reyes",
          roles: ["captain"],
          rollCall: boardedAt(),
        }),
      ],
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "booking-torn",
          fullName: "Tom Okafor",
          email: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "own_kit" },
          nitroxRequested: false,
          checkedIn: false,
          ...marks,
        },
      ],
    });

  it("keeps the count open while an old mark of theirs still needs a review", () => {
    const aboard = { rollCall: boardedAt() };
    expect(counts("after_dive_1", aboard).completeness.complete).toBe(true);
    const { summary, completeness } = counts("after_dive_1", {
      ...aboard,
      historicalReviewRequired: true,
    });
    expect(summary).toMatchObject({ unaccountedFor: 0, historicalReviewRequired: 1 });
    expect(completeness.complete).toBe(false);
  });

  it("is still awaited at the dock, where not boarded would otherwise settle them", () => {
    const { summary, completeness } = counts("departure");
    expect(summary).toMatchObject({ awaiting: 1, notBackAboard: 0, unaccountedFor: 1 });
    expect(completeness.complete).toBe(false);
  });

  it("is missing after a dive, and counted once", () => {
    const { summary, completeness } = counts("after_dive_1");
    expect(summary).toMatchObject({ awaiting: 0, notBackAboard: 1, unaccountedFor: 1 });
    expect(completeness.complete).toBe(false);
  });
});

describe("blockedAtDock", () => {
  const blocked: Parameters<typeof blockedAtDock>[0][number] = {
    readiness: { status: "blocked", blockers: [{ code: "waiver_not_sent" }] },
    notHere: false,
    rollCall: undefined,
  };

  it("counts a blocked diver as undecided or aboard, and one the desk released as neither", () => {
    expect(
      blockedAtDock([
        blocked,
        blocked,
        { ...blocked, notHere: true },
        { ...blocked, rollCall: boardedAt() },
        { ...blocked, rollCall: notBoardedAt() },
        { ...blocked, readiness: { status: "ready", blockers: [] } },
      ]),
    ).toEqual({ undecided: 2, aboard: 1 });
  });
});
