import { type CounterSeat, isNoShowAtCounter, isSettledAtCounter } from "@/lib/boarding/check-in";
import { type ReadinessResult, unavailableReadiness } from "@/lib/boarding/readiness";

export function isBlockedAtCounter(seat: CounterSeat): boolean {
  return seat.readiness.status !== "ready";
}

/** A released seat the desk saw and turned away (H-20261015-who-may-turn-someone). */
export function isTurnedAwayAtCounter(seat: CounterSeat): boolean {
  return isNoShowAtCounter(seat) && Boolean(seat.turnedAwayAt);
}

/** Everyone expected is here and nobody is blocked. An empty queue is not a cleared queue. */
export function counterIsClear(seats: readonly CounterSeat[]): boolean {
  // A seat a staffer released as a no-show is not somebody still to chase.
  const present = seats.filter((seat) => !isNoShowAtCounter(seat));
  return present.length > 0 && present.every(isSettledAtCounter);
}

/** The three counts in one pass, guaranteed disjoint: `here + cantBoard + toCome === expected`. */
export function counterTally(seats: readonly CounterSeat[]): {
  expected: number;
  here: number;
  cantBoard: number;
  toCome: number;
  notHere: number;
  turnedAway: number;
} {
  // A released seat leaves `expected` ("4 of 6", not "4 of 7"), and is reported separately.
  const released = seats.filter(isNoShowAtCounter);
  const turnedAway = released.filter(isTurnedAwayAtCounter).length;
  const notHere = released.length - turnedAway;
  const present = seats.filter((seat) => !isNoShowAtCounter(seat));
  const here = present.filter(isSettledAtCounter).length;
  const cantBoard = present.filter(isBlockedAtCounter).length;
  return {
    expected: present.length,
    here,
    cantBoard,
    toCome: present.length - here - cantBoard,
    notHere,
    turnedAway,
  };
}

export function readinessOrBlocked(readiness: ReadinessResult | undefined): ReadinessResult {
  return readiness === undefined ? unavailableReadiness() : readiness;
}
