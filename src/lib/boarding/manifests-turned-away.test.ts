import { describe, expect, it } from "vitest";
import { isTurnedAwaySeat } from "./manifests";

describe("isTurnedAwaySeat", () => {
  const at = new Date("2026-09-11T12:00:00Z");

  it.each([
    ["no_show", at, true],
    ["no_show", null, false],
    ["booked", at, false],
  ])("a %s seat stamped %o reads as turned away: %o", (status, turnedAwayAt, expected) => {
    expect(isTurnedAwaySeat({ status, turnedAwayAt })).toBe(expected);
  });
});
