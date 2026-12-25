import { describe, expect, it } from "vitest";
import type { SimilarDeparture } from "@/lib/bookings/similar-departures";
import { HOUR_MS, MINUTE_MS, nowDate, nowMs } from "@/lib/time/clock";
import {
  type NoShowGateInput,
  noShowClaim,
  noShowGate,
  rowCanBeReactivated,
  salvageOffer,
  seatIsHeld,
} from "./no-show";

const DEPARTURE = new Date("2026-09-11T14:00:00.000Z");

function gate(overrides: Partial<NoShowGateInput> = {}) {
  return noShowGate({
    bookingStatus: "booked",
    onTheWater: null,
    tripStatus: "scheduled",
    startsAt: DEPARTURE,
    now: new Date(DEPARTURE.getTime() + 10 * MINUTE_MS),
    ...overrides,
  });
}

describe("noShowGate", () => {
  it("holds an uncertain offline sighting for review", () => {
    expect(gate({ onTheWater: "uncertain" })).toBe("presence_uncertain");
  });
  /**
   * **The opening the dive-domain-expert review moved**. It sat at
   * the shop's dock call, which is when the diver was *asked* to be there —
   * but this tap does not write "late", it writes "did not come", and at the
   * dock call half the manifest is still in the car park.
   */
  it("opens when the boat leaves without them, not when the shop asked them to be there", () => {
    expect(gate({ now: new Date(DEPARTURE.getTime() - 30 * MINUTE_MS) })).toBe("before_departure");
    expect(gate({ now: new Date(DEPARTURE.getTime() - MINUTE_MS) })).toBe("before_departure");
    expect(gate({ now: DEPARTURE })).toBe("eligible");
  });

  /**
   * `dock_call_minutes` is the shop's diver-facing arrival time, and this gate
   * no longer reads it: a shop that asks divers to be there two hours early
   * does not thereby get two hours of "Not here?" over divers who are not late
   * at all. `NoShowGateInput` has no field left to pass it through.
   */
  it("gives a shop with a long dock call no earlier door than a shop without one", () => {
    expect(gate({ now: new Date(DEPARTURE.getTime() - 120 * MINUTE_MS) })).toBe("before_departure");
  });

  it("closes when the counter stops looking backwards", () => {
    expect(gate({ now: new Date(DEPARTURE.getTime() + 6 * HOUR_MS) })).toBe("eligible");
    expect(gate({ now: new Date(DEPARTURE.getTime() + 6 * HOUR_MS + MINUTE_MS) })).toBe(
      "window_closed",
    );
  });

  // Arrival is the trail's word, not a seat status: a diver the
  // desk checked in still holds a plain `booked` seat, which is what this gate
  // reads, so the door stays open for them exactly as for one never seen.
  it("stays open for a diver who checked in at the desk and then never boarded", () => {
    expect(gate({ bookingStatus: "booked" })).toBe("eligible");
  });

  /**
   * **The refusal this gate exists for.** A diver the crew's roll call puts on
   * the water — counted aboard, or recorded as not back from a dive — is a
   * person the manifest is holding, and marking them absent takes them off the
   * expected list. It is checked ahead of every other condition so nothing —
   * a cancelled trip, a closed window, a second tap — can answer first and
   * hide it.
   *
   * Which of the crew's two statements produced the `true` is decided one layer
   * down, in `onTheWaterByRollCall` (src/db/boarding/manifests/), because only a
   * reader of the roll-call trail can tell a dock `not_boarded` ("never left")
   * from an after-dive one ("did not come back") — and only that reader knows
   * to ask the crew table as well, for a staffer holding a seat on a trip they
   * crew. This gate is handed the fact.
   */
  it("never lets a diver the roll call puts on the water be marked absent", () => {
    expect(gate({ onTheWater: "boarded" })).toBe("already_boarded");
    expect(gate({ onTheWater: "boarded", bookingStatus: "no_show" })).toBe("already_boarded");
    expect(gate({ onTheWater: "boarded", bookingStatus: "cancelled" })).toBe("already_boarded");
    expect(gate({ onTheWater: "boarded", tripStatus: "cancelled" })).toBe("already_boarded");
    expect(gate({ onTheWater: "boarded", now: new Date(DEPARTURE.getTime() - 3 * HOUR_MS) })).toBe(
      "already_boarded",
    );
    expect(gate({ onTheWater: "boarded", now: new Date(DEPARTURE.getTime() + 12 * HOUR_MS) })).toBe(
      "already_boarded",
    );
  });

  it("never lets a diver missing after a dive be marked absent", () => {
    for (const other of [
      {},
      { bookingStatus: "no_show" },
      { tripStatus: "cancelled" },
      { now: new Date(DEPARTURE.getTime() - 3 * HOUR_MS) },
    ] as const) {
      expect(gate({ onTheWater: "missing_after_dive", ...other })).toBe(
        "already_missing_after_dive",
      );
    }
  });

  it("refuses a seat that is already marked, or was given up", () => {
    expect(gate({ bookingStatus: "no_show" })).toBe("already_marked");
    expect(gate({ bookingStatus: "cancelled" })).toBe("not_booked");
  });

  it("refuses a departure the weather called off", () => {
    expect(gate({ tripStatus: "cancelled" })).toBe("trip_cancelled");
  });
});

/**
 * **The same tap, two claims**. Before
 * the boat is gone the mark is about a seat the shop can still sell, over a
 * diver who may yet come running down the dock. After it, the seat is worth
 * nothing and the mark is a statement about a person that seven readers spend,
 * which is why the counter says a different sentence over it.
 */
describe("noShowClaim", () => {
  it("is about the seat while the boat is still there, late included", () => {
    expect(noShowClaim({ startsAt: DEPARTURE, now: DEPARTURE })).toBe("frees_seat");
    // The hour every "has it sailed?" question in this codebase allows,
    // because boats run late (`hasSailed`, src/lib/trips/trips.ts).
    expect(
      noShowClaim({
        startsAt: DEPARTURE,
        now: new Date(DEPARTURE.getTime() + HOUR_MS - MINUTE_MS),
      }),
    ).toBe("frees_seat");
  });

  it("is about the person once the boat has gone", () => {
    expect(noShowClaim({ startsAt: DEPARTURE, now: new Date(DEPARTURE.getTime() + HOUR_MS) })).toBe(
      "did_not_dive",
    );
    expect(
      noShowClaim({ startsAt: DEPARTURE, now: new Date(DEPARTURE.getTime() + 5 * HOUR_MS) }),
    ).toBe("did_not_dive");
  });
});

describe("seatIsHeld", () => {
  // Arrival is not a seat status: a checked-in diver's seat is
  // `booked`, so `booked` is the one status that holds a seat.
  it("counts the one status that holds a seat, and no others", () => {
    expect(seatIsHeld("booked")).toBe(true);
    // The boundary this ticket settles: a recorded no-show is the shop's seat
    // to sell, which is what makes the wait-list invite beside it honest.
    expect(seatIsHeld("no_show")).toBe(false);
    expect(seatIsHeld("cancelled")).toBe(false);
  });
});

describe("salvageOffer", () => {
  const alternative: SimilarDeparture = {
    tripId: "trip-2",
    title: "Two-Tank Reef",
    startsAt: new Date("2026-09-12T14:00:00.000Z"),
    reason: "same_site",
  };

  it("offers the wait list first — those divers asked for this exact boat", () => {
    expect(salvageOffer({ waitlistCount: 3, alternatives: [alternative] })).toEqual({
      kind: "waitlist",
      count: 3,
    });
    expect(salvageOffer({ waitlistCount: 1, alternatives: [alternative] })).toMatchObject({
      kind: "waitlist",
    });
  });

  // The second offer is about the diver, not the seat: nobody else can take a
  // seat on a different boat, so what is left to salvage is the day of the
  // person the seat was taken from.
  it("offers the diver who missed another day when nobody is waiting", () => {
    expect(salvageOffer({ waitlistCount: 0, alternatives: [alternative] })).toEqual({
      kind: "rebook",
      departures: [alternative],
    });
  });

  it("offers nothing rather than inventing something", () => {
    expect(salvageOffer({ waitlistCount: 0, alternatives: [] })).toEqual({ kind: "none" });
  });
});

describe("rowCanBeReactivated (#2484)", () => {
  const ahead = new Date(nowMs() + HOUR_MS);
  const behind = new Date(nowMs() - HOUR_MS);

  it("takes a cancelled row on any departure and a no-show on one still ahead", () => {
    expect(rowCanBeReactivated("cancelled", behind)).toBe(true);
    expect(rowCanBeReactivated("cancelled", ahead)).toBe(true);
    expect(rowCanBeReactivated("no_show", ahead)).toBe(true);
  });

  it("refuses a no-show once the departure has started, and every live seat", () => {
    expect(rowCanBeReactivated("no_show", behind)).toBe(false);
    expect(rowCanBeReactivated("booked", ahead)).toBe(false);
    expect(rowCanBeReactivated("booked", behind)).toBe(false);
  });

  it("refuses a no-show at the very start time", () => {
    expect(rowCanBeReactivated("no_show", nowDate())).toBe(false);
  });
});
