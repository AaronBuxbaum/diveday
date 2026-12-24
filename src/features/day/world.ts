/**
 * The shop's day as the harness walks it. `scripts/simulate-day` walks these states, and `pnpm check:repo route-coverage` names any without a capture or an exemption.
 * Plain data and erasable syntax only, so Playwright, vitest and plain Node load it.
 */

export type DayState = {
  readonly id: string;
  readonly capture?: string;
  /** Why no capture photographs it. Exactly one of `capture` and `exempt` is set. */
  readonly exempt?: string;
};

const AN_ACT =
  "An act the simulator walks, not a reading of the day: the pages it passes through are captured by route.";
const ON_THE_WATER =
  "The boat's mid-day states are walked by the simulator, which photographs each; no fixture shop can sit on the water (the clock is the only lever).";

/** Order matters: the simulator refuses to skip a state. */
export const DAY_STATES: readonly DayState[] = Object.freeze([
  { id: "shop-open", capture: "today-empty" },
  { id: "seat-booked", exempt: AN_ACT },
  { id: "waiver-signed", exempt: AN_ACT },
  {
    id: "card-added",
    exempt: AN_ACT,
  },
  { id: "card-verified", exempt: AN_ACT },
  { id: "checked-in", exempt: AN_ACT },
  { id: "boarding", exempt: ON_THE_WATER },
  { id: "roll-call-departure", exempt: ON_THE_WATER },
  { id: "underway", exempt: ON_THE_WATER },
  { id: "roll-call-after-dives", exempt: ON_THE_WATER },
  { id: "heading-in", exempt: ON_THE_WATER },
  { id: "home", capture: "today-evening" },
  { id: "evening", capture: "today-all-home" },
  { id: "recap-sent", exempt: AN_ACT },
  { id: "recap-read", exempt: AN_ACT },
]);
