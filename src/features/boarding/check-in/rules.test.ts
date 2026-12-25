import { describe, expect, it } from "vitest";
import { counterIsDone, isNoShowAtCounter, isSettledAtCounter } from "@/lib/boarding/check-in";
import {
  counterIsClear,
  counterTally,
  isBlockedAtCounter,
  isTurnedAwayAtCounter,
  readinessOrBlocked,
} from "./rules";

const seat = (bookingStatus: string, status: "ready" | "blocked" = "ready", checkedIn = false) => ({
  bookingStatus,
  checkedIn,
  readiness: { status },
});

/** A held seat the desk's arrival trail has seen (arrival is a trail, not a status). */
const here = (status: "ready" | "blocked" = "ready") => seat("booked", status, true);

describe("isSettledAtCounter", () => {
  it("is true only for a diver who is through the counter and still cleared", () => {
    expect(isSettledAtCounter(here())).toBe(true);
    expect(isSettledAtCounter(seat("booked"))).toBe(false);
  });

  /**
   * Arrival is the trail's word, so the seat word alone says
   * nothing. A `booked` seat the trail has seen is through the counter; a
   * released seat whose `arrived` row still stands (the desk wrote them off
   * after a sighting) must never count as here or let the counter go clear.
   */
  it("reads arrival from the trail, and never counts a released seat with a standing sighting", () => {
    expect(isSettledAtCounter(seat("booked", "ready", true))).toBe(true);
    const releasedButSeen = seat("no_show", "ready", true);
    expect(counterTally([releasedButSeen, seat("booked")])).toEqual({
      expected: 1,
      here: 0,
      cantBoard: 0,
      toCome: 1,
      notHere: 1,
      turnedAway: 0,
    });
    expect(counterIsClear([releasedButSeen, seat("booked")])).toBe(false);
    expect(counterIsClear([releasedButSeen])).toBe(false);
  });

  /**
   * The safety case this predicate exists for: readiness is re-read on every
   * render and a check-in does not freeze it, so a diver who came through the
   * door an hour ago can be blocked by the time the boat loads. That seat is
   * work, not a receipt.
   */
  it("is false for a checked-in diver readiness has since blocked", () => {
    expect(isSettledAtCounter(here("blocked"))).toBe(false);
  });
});

describe("isBlockedAtCounter", () => {
  it("counts a blocked seat whether or not it has checked in", () => {
    expect(isBlockedAtCounter(seat("booked", "blocked"))).toBe(true);
    expect(isBlockedAtCounter(here("blocked"))).toBe(true);
    expect(isBlockedAtCounter(here())).toBe(false);
  });
});

describe("counterIsClear", () => {
  it("is false for an empty queue — nothing to celebrate having cleared", () => {
    expect(counterIsClear([])).toBe(false);
  });

  it("is false while at least one diver is still to come", () => {
    expect(counterIsClear([here(), seat("booked"), here()])).toBe(false);
  });

  it("is true once every diver is through the counter and cleared", () => {
    expect(counterIsClear([here(), here()])).toBe(true);
    expect(counterIsClear([here()])).toBe(true);
  });

  /**
   * A staffer who marks the last outstanding name "Not here" has said, in as
   * many words, that nobody is left to chase — so the accent lands. Counting
   * the released seat as outstanding would leave the counter arguing with the
   * person who just told it.
   */
  it("is true when the only diver left was marked not here", () => {
    expect(counterIsClear([here(), seat("no_show")])).toBe(true);
  });

  it("is still false when a released seat is the only row at all", () => {
    expect(counterIsClear([seat("no_show")])).toBe(false);
  });

  /**
   * The earned line is the app's signal to stop chasing, so it may not fire
   * over a boat that still has a diver readiness will not clear — the exact
   * shape a `dive-domain-expert` pass caught on the shipped counter, where a
   * checked-in diver who went blocked left the instrument green.
   */
  it("is false when everyone is here but one of them cannot board", () => {
    expect(counterIsClear([here(), here("blocked")])).toBe(false);
  });
});

describe("counterTally", () => {
  /**
   * The property the instrument's composition rests on: the figure, the two
   * remainder phrases and the meter's three bands are one statement about one
   * boat. They were not — `toCome` was `expected - here` and counted the
   * blocked divers a second time, so the words said "3 to come · 2 can't board
   * yet" over a meter drawing 7, 2 and 1, and the whole point of a figure is
   * that nobody has to subtract.
   */
  it("cuts a boat into three groups that sum to everyone expected", () => {
    const tally = counterTally([
      here(),
      here(),
      here("blocked"),
      seat("booked", "blocked"),
      seat("booked"),
    ]);
    expect(tally).toEqual({
      expected: 5,
      here: 2,
      cantBoard: 2,
      toCome: 1,
      notHere: 0,
      turnedAway: 0,
    });
    expect(tally.here + tally.cantBoard + tally.toCome).toBe(tally.expected);
  });

  it("counts nobody as here while readiness refuses them, checked in or not", () => {
    expect(counterTally([here("blocked")])).toEqual({
      expected: 1,
      here: 0,
      cantBoard: 1,
      toCome: 0,
      notHere: 0,
      turnedAway: 0,
    });
  });

  it("is all zeroes for a departure with nobody on it", () => {
    expect(counterTally([])).toEqual({
      expected: 0,
      here: 0,
      cantBoard: 0,
      toCome: 0,
      notHere: 0,
      turnedAway: 0,
    });
  });

  /**
   * **A released seat leaves `expected` and is still said out loud**. Both halves matter: the
   * figure is a claim about who the boat is
   * carrying, so "4 of 7 here" over a diver a staffer has already said is not
   * coming is a figure that can never complete — and a count that silently
   * drops a person is the other way to lie about a boat.
   */
  it("takes a released seat out of everyone expected and reports it separately", () => {
    const tally = counterTally([here(), seat("booked"), seat("no_show")]);
    expect(tally).toEqual({
      expected: 2,
      here: 1,
      cantBoard: 0,
      toCome: 1,
      notHere: 1,
      turnedAway: 0,
    });
    expect(tally.here + tally.cantBoard + tally.toCome).toBe(tally.expected);
  });

  /**
   * The double count the three bands would otherwise carry: a released seat
   * whose readiness never cleared is one row, and it must not be both
   * `cantBoard` and `notHere`.
   */
  it("does not also count a released seat as unable to board", () => {
    expect(counterTally([seat("no_show", "blocked")])).toEqual({
      expected: 0,
      here: 0,
      cantBoard: 0,
      toCome: 0,
      notHere: 1,
      turnedAway: 0,
    });
  });
});

describe("turned away at the desk", () => {
  const turnedAway = {
    bookingStatus: "no_show",
    checkedIn: false,
    readiness: { status: "blocked" },
    turnedAwayReason: "card",
    turnedAwayAt: new Date("2026-10-16T07:00:00.000Z"),
  };

  /**
   * H-20261015-who-may-turn-someone: the same release as "Not here", a different statement. The desk saw
   * this diver, so the count that says "not here" must not include them.
   */
  it("counts a turned-away seat apart from a diver who never came", () => {
    const tally = counterTally([here(), seat("no_show"), turnedAway]);
    expect(tally).toEqual({
      expected: 1,
      here: 1,
      cantBoard: 0,
      toCome: 0,
      notHere: 1,
      turnedAway: 1,
    });
  });

  /** Erasure clears the category and keeps the fact (layer 3 review, dde-2 #4). */
  it("stays turned away when erasure has cleared the category", () => {
    expect(isTurnedAwayAtCounter({ ...turnedAway, turnedAwayReason: null })).toBe(true);
    expect(isTurnedAwayAtCounter({ ...turnedAway, turnedAwayAt: null })).toBe(false);
  });

  it("is a released seat, finished at the counter, and only with a turn-away", () => {
    expect(isTurnedAwayAtCounter(turnedAway)).toBe(true);
    expect(isNoShowAtCounter(turnedAway)).toBe(true);
    expect(counterIsDone(turnedAway)).toBe(true);
    expect(isTurnedAwayAtCounter(seat("no_show"))).toBe(false);
    // A reason never makes a held seat turned away.
    expect(isTurnedAwayAtCounter({ ...turnedAway, bookingStatus: "booked" })).toBe(false);
  });
});

describe("isNoShowAtCounter and counterIsDone", () => {
  it("marks only a released seat, and never a checked-in one", () => {
    expect(isNoShowAtCounter(seat("no_show"))).toBe(true);
    expect(isNoShowAtCounter(here())).toBe(false);
    expect(isNoShowAtCounter(seat("booked"))).toBe(false);
  });

  /**
   * The split `CounterQueue` draws its working list on. A released seat needs
   * no tap, so it leaves the list of work — but it is not "settled" either,
   * and the two groups are drawn from two predicates for that reason.
   */
  it("is the counter's finished set: settled or released, never merely booked", () => {
    expect(counterIsDone(here())).toBe(true);
    expect(counterIsDone(seat("no_show"))).toBe(true);
    expect(counterIsDone(seat("booked"))).toBe(false);
    expect(counterIsDone(here("blocked"))).toBe(false);
  });
});

describe("readinessOrBlocked", () => {
  it("blocks a seat whose readiness could not be read, and passes on one that could", () => {
    expect(readinessOrBlocked(undefined)).toEqual({
      status: "blocked",
      blockers: [{ code: "readiness_unavailable" }],
    });
    const ready = { status: "ready" as const, blockers: [] };
    expect(readinessOrBlocked(ready)).toBe(ready);
  });
});
